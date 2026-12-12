import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

const digest = text => createHash("sha256").update(text).digest("hex");
const runner = /^(?:(?:npm|pnpm|yarn|bun) (?:run )?(?:build|test|lint|check|typecheck)|(?:npx |pnpm exec |bunx )?(?:vitest|jest|pytest)|python3? -m (?:pytest|unittest)|go test|cargo (?:test|check|build)|node --test)(?: |$)/;
function eligible(call) {
  if (!["bash","powershell"].includes(call.name)) return false;
  const command = call.arguments?.command ?? call.arguments?.script;
  return typeof command === "string" && command.length <= 1024 && runner.test(command.trim()) &&
    !/[;&|`<>$\r\n]/.test(command);
}

// A run must stand on its own. Never summarize a unique line, reorder records or trim the tail.
export function foldLog(text) {
  if (typeof text !== "string" || text.length < 2048 || text.length > 256 * 1024) return;
  const lines = text.split("\n");
  const output = [];
  let repeats = 0;
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    let next = i + 1;
    while (next < lines.length && lines[next] === line) next++;
    const count = next - i;
    if (count >= 8 && line.length * (count - 1) >= 512 && line.trim() && !line.includes("[Pi Studio: previous line") &&
        !/\b(?:errors?|fail(?:ed|ure)?|exception|fatal|warn(?:ing)?|passed|skipped|assert(?:ion)?(?:error)?|panic|traceback|stderr|stack|exit|timeout)\b|错误|失败|警告|异常|通过/i.test(line)) {
      output.push(line, "[Pi Studio: previous line repeated " + (count-1) + " more times]" + (line.endsWith("\r") ? "\r" : ""));
      repeats += count - 1;
    } else {
      for (let index = i; index < next; index++) output.push(line);
    }
    i = next;
  }
  if (!repeats) return;
  const folded = output.join("\n");
  return {text:folded, repeats, bytes:Buffer.byteLength(text)-Buffer.byteLength(folded)};
}

function readLines(read) {
  if (!read.offset || !read.limit) return;
  const body = read.raw.slice(0,read.raw.length - read.continuation.length);
  const lines = body.split("\n");
  if (lines.length > read.limit || lines.length > 2000 ||
      !Number.isSafeInteger(read.offset + lines.length)) return;
  if (read.continuation && !read.continuation.endsWith("Use offset=" + (read.offset + lines.length) + " to continue.]")) return;
  return lines;
}

// Match by absolute line number, never by searching for a repeated code fragment.
function overlapReference(anchors, current) {
  const lines = readLines(current);
  if (!lines) return;
  const matches = [];
  for (const previous of anchors) {
    const oldLines = readLines(previous);
    if (!oldLines) return;
    const start = Math.max(current.offset,previous.offset);
    const end = Math.min(current.offset + lines.length, previous.offset + oldLines.length);
    let chars = 0;
    for (let line=start; line<end; line++) {
      const next = lines[line-current.offset];
      if (next !== oldLines[line-previous.offset]) return;
      chars += next.length;
    }
    if (end-start < 8 || chars < 1024) continue;
    const note = "[Pi Studio: lines " + start + "-" + (end-1) +
      " match the earlier read of this path at offset " + previous.offset +
      ", limit " + previous.limit + ". Only these lines are omitted.]";
    matches.push({start,end,note});
  }
  if (!matches.length) return;
  // Validate all intersections before replacing any text. Working backwards
  // preserves the source offsets even when the read spans several windows.
  for (const {start,end,note} of matches.sort((a,b)=>b.start-a.start)) {
    lines.splice(start-current.offset,end-start,note);
  }
  return lines.join("\n") + current.continuation;
}

// Retain only explicit, non-overlapping windows. A new read invalidates every
// intersecting anchor even when only a single line changed.
function disjoint(a, b) {
  return a.offset && b.offset && a.limit && b.limit &&
    (a.offset - b.offset >= b.limit || b.offset - a.offset >= a.limit);
}

// Only compare successful text reads still present in this request.
// Keep the first complete copy in place so appending messages cannot rewrite a warm prefix.
function readReference(files, call, message, raw) {
  const args = call.arguments;
  const path = args?.path;
  if (typeof path !== "string" || !path || path.length > 4096) return;
  const anchors = files.get(path) ?? [];
  files.delete(path);
  const {offset,limit} = args;
  if (Object.keys(args).some(key => !["path","offset","limit"].includes(key)) ||
      [offset,limit].some(n => n !== undefined && (!Number.isSafeInteger(n) || n < 1)) ||
      message.isError !== false || message.details != null ||
      typeof raw !== "string" || raw.length < 1024 || raw.length > 51200 ||
      raw.includes("[Pi Studio:") || /truncated/i.test(raw)) return;
  const continuation = /\n\n\[\d+ more lines? in file\. Use offset=\d+ to continue\.\]$/.exec(raw)?.[0] ?? "";
  if (!continuation && /Use offset=|more lines in file/i.test(raw)) return;
  const current = {raw,offset,limit,continuation};
  const overlaps = anchors.filter(item => !disjoint(item,current));
  const previous = overlaps[0];
  const retained = anchors.filter(item => disjoint(item,current)).slice(0,3);
  if (previous && (previous.offset !== offset || previous.limit !== limit)) {
    const text = overlapReference(overlaps,current);
    // A partial projection cannot serve as the source for another reference.
    if (text) {
      if (retained.length) files.set(path,retained);
      return {text,bytes:Buffer.byteLength(raw)-Buffer.byteLength(text),repeats:0};
    }
  }
  if (files.size >= 64) files.delete(files.keys().next().value);
  files.set(path,[current,...retained]);
  if (raw.length < 2048 || previous?.raw !== raw || previous.offset !== offset || previous.limit !== limit) return;
  const text = "[Pi Studio: identical read. This read returned the same text as the last complete result for this path and range above.]" + continuation;
  return {text,bytes:Buffer.byteLength(raw)-Buffer.byteLength(text),repeats:0};
}

export function createLogFolder() {
  // Cache by content, never by provider call ID (IDs can repeat across retries).
  const memo = new Map();
  return (messages, {logs = true, reads = false} = {}) => {
    const files = new Map();
    let readReferences = 0;
    let projected;
    let bytes = 0;
    let repeats = 0;
    const calls = new Map();
    for (const [index,message] of messages.entries()) {
      if (message.role === "assistant" && Array.isArray(message.content)) {
        for (const call of message.content) {
          if (call.type !== "toolCall" || !call.id) continue;
          const allowed = (logs && eligible(call)) || (reads && call.name === "read");
          calls.set(call.id, allowed && !calls.has(call.id) ? call : null);
        }
        continue;
      }
      if (message.role !== "toolResult") continue;
      const call = calls.get(message.toolCallId);
      calls.delete(message.toolCallId);
      if (!call || call.name !== message.toolName) {
        if (message.toolName === "read") files.clear();
        continue;
      }
      const parts = message.content;
      const raw = Array.isArray(parts) && parts.length === 1 && parts[0]?.type === "text" ? parts[0].text : undefined;
      let result;
      if (call.name === "read") {
        result = readReference(files,call,message,raw);
        if (result) readReferences++;
      } else {
        if (typeof raw !== "string" || raw.length < 2048 || raw.length > 256 * 1024) continue;
        const key = digest(raw);
        result = memo.has(key) ? memo.get(key) : foldLog(raw);
        if (!memo.has(key) && (!result || result.text.length <= 16384)) {
          if (memo.size >= 32) memo.delete(memo.keys().next().value);
          memo.set(key,result);
        }
      }
      if (!result) continue;
      projected ??= messages.slice();
      projected[index] = {...message,content:[{...parts[0],text:result.text}]};
      bytes += result.bytes;
      repeats += result.repeats;
    }
    if (projected) return {messages:projected,bytes,repeats,readReferences};
  };
}

function prefixOf(body, model) {
  if (!body || typeof body !== "object") return;
  let system = body.instructions ?? body.system ?? body.systemInstruction;
  if (system === undefined && Array.isArray(body.messages)) {
    system = body.messages.filter(m => m.role === "system" || m.role === "developer");
  }
  if (system === undefined) return;
  return {
    model: JSON.stringify([model?.provider,model?.id,body.model]),
    system:digest(JSON.stringify(system)),
    tools:digest(JSON.stringify(body.tools ?? []))
  };
}

// Only counters and comparison flags can enter a reply record. No raw prompts, hashes or tool definitions.
export function observeContext(pi) {
  const flag = process.env.PI_STUDIO_LOG_FOLDING;
  let fold = createLogFolder();
  let options;
  let previous;
  let current;
  let savings;
  pi.on("session_switch", () => {
    previous = current = savings = undefined;
    fold = createLogFolder();
    options = undefined;
  });
  pi.on("before_agent_start", () => {
    options = undefined;
    try {
      const mode = flag && readFileSync(flag,"utf8");
      if (mode === "1" || mode === "reads" || mode === "both") {
        options = {logs:mode !== "reads", reads:mode !== "1"};
      }
    } catch { /* Missing policy leaves the original context intact. */ }
  });
  pi.on("turn_start", () => { current = undefined; savings = undefined; });
  pi.on("context", event => {
    savings = undefined;
    if (!options) return;
    try {
      const result = fold(event.messages,options);
      if (!result) return;
      savings = {bytes:result.bytes,repeats:result.repeats,readReferences:result.readReferences};
      return { messages:result.messages };
    } catch { savings = undefined; }
  });
  pi.on("before_provider_request", (event,ctx) => {
    try { current = prefixOf(event.payload,ctx.model); }
    catch { current = undefined; }
  });
  return message => {
    const comparable = current && previous;
    const result = comparable || savings ? {
      ...savings,
      ...(comparable ? {
        systemChanged:previous.system !== current.system,
        toolsChanged:previous.tools !== current.tools,
        modelChanged:previous.model !== current.model
      } : {})
    } : undefined;
    previous = message.stopReason === "error" || message.stopReason === "aborted" ? undefined : current;
    current = undefined;
    savings = undefined;
    return result;
  };
}
