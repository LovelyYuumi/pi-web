import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isPathInsideDir } from "../platform/paths.js";
import { killPidTree } from "../platform/process.js";
import type { LspActiveInstanceInfo, LspOverviewPayload } from "../shared/types.js";
import {
  detectLanguageForFile,
  probeAllLanguageServers,
  readLspSettings,
  resolveLanguageServer,
  type ResolvedLanguageServer
} from "./lsp-registry.js";

const DEFAULT_IDLE_REAP_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 12_000;
const POST_EDIT_DIAG_WAIT_MS = 900;
const MAX_POST_EDIT_ERRORS = 10;
const MAX_FILE_READ_BYTES = 2 * 1024 * 1024;

const BLOCKED_SECRET_BASENAMES = new Set([
  "auth.json",
  "mcp-auth.json",
  "browser-sessions.json",
  "control.token"
]);

export interface LspLocation {
  path: string;
  line: number;
  column: number;
  preview?: string;
  isDefinition?: boolean;
  isWriteAccess?: boolean;
}

export interface LspSymbolItem {
  name: string;
  kind: string;
  path: string;
  line: number;
  column: number;
  containerName?: string;
}

export interface LspDiagnosticItem {
  path: string;
  line: number;
  column: number;
  severity: "error" | "warning" | "info";
  code?: string;
  message: string;
  fingerprint: string;
}

export type LspToolAction = "definition" | "references" | "symbols" | "hover" | "diagnostics";

export interface LspBridgeRequest {
  op: "tool" | "pre_edit" | "post_edit";
  action?: LspToolAction;
  path?: string;
  line?: number;
  column?: number;
  query?: string;
  limit?: number;
  baselineCounts?: Record<string, number>;
}

export interface LspBridgeResponse {
  ok: boolean;
  available: boolean;
  skipped?: boolean;
  languageId?: string;
  serverLabel?: string;
  error?: string;
  locations?: LspLocation[];
  symbols?: LspSymbolItem[];
  hover?: string | null;
  diagnostics?: LspDiagnosticItem[];
  baselineCounts?: Record<string, number>;
  newErrors?: LspDiagnosticItem[];
  text?: string;
}

interface LspSessionDriver {
  readonly languageId: string;
  readonly workspaceRoot: string;
  readonly label: string;
  readonly protocol: "tsserver" | "lsp";
  readonly pid: number | undefined;
  lastUsedAt: number;
  isAlive(): boolean;
  syncFileFromDisk(absPath: string): Promise<void>;
  definition(absPath: string, line: number, column: number): Promise<LspLocation[]>;
  references(absPath: string, line: number, column: number, limit: number): Promise<LspLocation[]>;
  symbols(absPath: string | undefined, query: string | undefined, limit: number): Promise<LspSymbolItem[]>;
  hover(absPath: string, line: number, column: number): Promise<string | null>;
  diagnostics(absPath: string, opts?: { waitMs?: number; errorsOnly?: boolean }): Promise<LspDiagnosticItem[]>;
  dispose(): Promise<void>;
}

function diagnosticFingerprint(code: string | undefined, message: string): string {
  return `${code ?? ""}|${message.trim().slice(0, 240)}`;
}

function countDiagnosticFingerprints(items: readonly LspDiagnosticItem[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const item of items) {
    counts[item.fingerprint] = (counts[item.fingerprint] ?? 0) + 1;
  }
  return counts;
}

/**
 * Computes newly introduced errors by comparing multiset counts keyed on `(code, message)`.
 * Shifting line numbers of pre-existing errors when lines are inserted above will NOT trigger false positives.
 */
export function diffNewlyIntroducedErrors(
  baselineCounts: Record<string, number> | undefined,
  currentErrors: readonly LspDiagnosticItem[]
): LspDiagnosticItem[] {
  const remaining = new Map<string, number>();
  if (baselineCounts) {
    for (const [k, v] of Object.entries(baselineCounts)) {
      if (typeof v === "number" && v > 0) remaining.set(k, v);
    }
  }
  const added: LspDiagnosticItem[] = [];
  for (const err of currentErrors) {
    const prevCount = remaining.get(err.fingerprint) ?? 0;
    if (prevCount > 0) {
      remaining.set(err.fingerprint, prevCount - 1);
      continue;
    }
    added.push(err);
    if (added.length >= MAX_POST_EDIT_ERRORS) break;
  }
  return added;
}

function readSourceLinePreview(absPath: string, oneBasedLine: number): string | undefined {
  try {
    const st = lstatSync(absPath);
    if (!st.isFile() || st.size > MAX_FILE_READ_BYTES) return undefined;
    const lines = readFileSync(absPath, "utf8").split(/\r?\n/);
    const text = lines[oneBasedLine - 1];
    return typeof text === "string" ? text.trim().slice(0, 160) : undefined;
  } catch {
    return undefined;
  }
}

function toDisplayPath(workspaceRoot: string, absPath: string): string {
  try {
    const rel = relative(workspaceRoot, absPath).replace(/\\/g, "/");
    if (rel && !rel.startsWith("..") && !isAbsolute(rel)) return rel;
  } catch {
    // fallback
  }
  return absPath;
}

function readSafeFileText(absPath: string): string | null {
  try {
    const st = lstatSync(absPath);
    if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_FILE_READ_BYTES) return null;
    return readFileSync(absPath, "utf8");
  } catch {
    return null;
  }
}

function inferTsScriptKind(absPath: string): "TS" | "TSX" | "JS" | "JSX" {
  const lower = absPath.toLowerCase();
  if (lower.endsWith(".tsx")) return "TSX";
  if (lower.endsWith(".jsx")) return "JSX";
  if (lower.endsWith(".js") || lower.endsWith(".mjs") || lower.endsWith(".cjs")) return "JS";
  return "TS";
}

/**
 * Framed `Content-Length` stdio stream parser (UTF-8 byte-accurate).
 */
class ContentLengthParser {
  private buf: Buffer = Buffer.alloc(0);

  push(chunk: Buffer, onMessage: (msg: Record<string, unknown>) => void): void {
    this.buf = this.buf.length === 0 ? chunk : Buffer.concat([this.buf, chunk]);
    while (true) {
      const headerEnd = this.buf.indexOf("\r\n\r\n");
      if (headerEnd < 0) break;
      const headerText = this.buf.subarray(0, headerEnd).toString("ascii");
      const match = /Content-Length:\s*(\d+)/i.exec(headerText);
      if (!match) {
        this.buf = this.buf.subarray(headerEnd + 4);
        continue;
      }
      const byteLen = Number(match[1]);
      const bodyStart = headerEnd + 4;
      if (this.buf.length < bodyStart + byteLen) break;
      const bodySlice = this.buf.subarray(bodyStart, bodyStart + byteLen);
      this.buf = this.buf.subarray(bodyStart + byteLen);
      try {
        const parsed = JSON.parse(bodySlice.toString("utf8")) as Record<string, unknown>;
        if (parsed && typeof parsed === "object") onMessage(parsed);
      } catch {
        // Ignore malformed frame
      }
    }
  }
}

/**
 * Zero-install TypeScript / JavaScript driver backed directly by `typescript/lib/tsserver.js`.
 */
class TsServerDriver implements LspSessionDriver {
  readonly languageId = "typescript";
  readonly protocol = "tsserver" as const;
  readonly workspaceRoot: string;
  readonly label: string;
  lastUsedAt = Date.now();

  private child: ChildProcess | null = null;
  private alive = false;
  private seq = 0;
  private readonly parser = new ContentLengthParser();
  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly openedFiles = new Set<string>();

  constructor(private readonly server: ResolvedLanguageServer, workspaceRoot: string) {
    this.workspaceRoot = workspaceRoot;
    this.label = server.label;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  isAlive(): boolean {
    return this.alive && Boolean(this.child && !this.child.killed && this.child.exitCode === null);
  }

  async start(): Promise<void> {
    if (this.isAlive()) return;
    const child = spawn(this.server.command, this.server.args, {
      cwd: this.workspaceRoot,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true
    });
    this.child = child;
    this.alive = true;

    child.stdout?.on("data", (chunk: Buffer) => {
      this.parser.push(chunk, (msg) => {
        if (msg.type === "response" && typeof msg.request_seq === "number") {
          const entry = this.pending.get(msg.request_seq);
          if (!entry) return;
          this.pending.delete(msg.request_seq);
          clearTimeout(entry.timer);
          if (msg.success === false) {
            entry.reject(new Error(typeof msg.message === "string" ? msg.message : "tsserver request failed"));
          } else {
            entry.resolve(msg.body);
          }
        }
      });
    });

    child.on("exit", () => {
      this.alive = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error("tsserver exited"));
      }
      this.pending.clear();
      this.openedFiles.clear();
    });

    child.on("error", () => {
      this.alive = false;
    });

    await this.request("configure", {
      hostInfo: "pi-studio-lsp",
      preferences: { disableSuggestions: false }
    }).catch(() => {});
  }

  private sendNoReply(command: string, args: Record<string, unknown>): void {
    if (!this.isAlive() || !this.child?.stdin?.writable) return;
    const seq = ++this.seq;
    this.child.stdin.write(`${JSON.stringify({ seq, type: "request", command, arguments: args })}\n`);
  }

  private request(command: string, args: Record<string, unknown>, timeoutMs = REQUEST_TIMEOUT_MS): Promise<any> {
    if (!this.isAlive() || !this.child?.stdin?.writable) {
      return Promise.reject(new Error("tsserver is not running"));
    }
    const seq = ++this.seq;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(seq);
        rejectReq(new Error(`tsserver ${command} timed out`));
      }, timeoutMs);
      this.pending.set(seq, { resolve: resolveReq, reject: rejectReq, timer });
      this.child!.stdin!.write(`${JSON.stringify({ seq, type: "request", command, arguments: args })}\n`);
    });
  }

  async syncFileFromDisk(absPath: string): Promise<void> {
    this.lastUsedAt = Date.now();
    const content = readSafeFileText(absPath);
    if (content === null) {
      if (this.openedFiles.has(absPath)) {
        this.sendNoReply("close", { file: absPath });
        this.openedFiles.delete(absPath);
      }
      return;
    }
    if (this.openedFiles.has(absPath)) {
      this.sendNoReply("close", { file: absPath });
    }
    this.sendNoReply("open", {
      file: absPath,
      fileContent: content,
      scriptKindName: inferTsScriptKind(absPath),
      projectRootPath: this.workspaceRoot
    });
    this.openedFiles.add(absPath);
  }

  async definition(absPath: string, line: number, column: number): Promise<LspLocation[]> {
    await this.syncFileFromDisk(absPath);
    const body = await this.request("definitionAndBoundSpan", { file: absPath, line, offset: column });
    const defs = Array.isArray(body?.definitions) ? body.definitions : [];
    return defs.slice(0, 50).map((d: any) => {
      const file = typeof d.file === "string" ? d.file : absPath;
      const startLine = Number(d.start?.line || 1);
      const startCol = Number(d.start?.offset || 1);
      return {
        path: toDisplayPath(this.workspaceRoot, file),
        line: startLine,
        column: startCol,
        preview: readSourceLinePreview(file, startLine)
      };
    });
  }

  async references(absPath: string, line: number, column: number, limit: number): Promise<LspLocation[]> {
    await this.syncFileFromDisk(absPath);
    const body = await this.request("references", { file: absPath, line, offset: column });
    const refs = Array.isArray(body?.refs) ? body.refs : [];
    return refs.slice(0, limit).map((r: any) => {
      const file = typeof r.file === "string" ? r.file : absPath;
      const startLine = Number(r.start?.line || 1);
      const startCol = Number(r.start?.offset || 1);
      return {
        path: toDisplayPath(this.workspaceRoot, file),
        line: startLine,
        column: startCol,
        preview: typeof r.lineText === "string" ? r.lineText.trim().slice(0, 160) : readSourceLinePreview(file, startLine),
        ...(r.isDefinition ? { isDefinition: true } : {}),
        ...(r.isWriteAccess ? { isWriteAccess: true } : {})
      };
    });
  }

  async symbols(absPath: string | undefined, query: string | undefined, limit: number): Promise<LspSymbolItem[]> {
    this.lastUsedAt = Date.now();
    if (absPath) {
      await this.syncFileFromDisk(absPath);
      const root = await this.request("navtree", { file: absPath });
      const out: LspSymbolItem[] = [];
      const q = (query ?? "").trim().toLowerCase();
      const displayPath = toDisplayPath(this.workspaceRoot, absPath);
      const walk = (node: any, container?: string) => {
        if (!node || out.length >= limit) return;
        const name = typeof node.text === "string" ? node.text : "";
        const kind = typeof node.kind === "string" ? node.kind : "symbol";
        if (name && name !== "<global>" && (!q || name.toLowerCase().includes(q))) {
          const span = node.nameSpan ?? node.spans?.[0];
          out.push({
            name,
            kind,
            path: displayPath,
            line: Number(span?.start?.line || 1),
            column: Number(span?.start?.offset || 1),
            ...(container ? { containerName: container } : {})
          });
        }
        const nextContainer = name && name !== "<global>" ? name : container;
        if (Array.isArray(node.childItems)) {
          for (const child of node.childItems) walk(child, nextContainer);
        }
      };
      walk(root);
      return out;
    }

    const searchValue = (query ?? "").trim();
    if (!searchValue) return [];
    const items = await this.request("navto", { searchValue, maxResultCount: limit });
    if (!Array.isArray(items)) return [];
    return items.slice(0, limit).map((item: any) => ({
      name: String(item.name || ""),
      kind: String(item.kind || "symbol"),
      path: toDisplayPath(this.workspaceRoot, String(item.file || "")),
      line: Number(item.start?.line || 1),
      column: Number(item.start?.offset || 1),
      ...(typeof item.containerName === "string" && item.containerName ? { containerName: item.containerName } : {})
    }));
  }

  async hover(absPath: string, line: number, column: number): Promise<string | null> {
    await this.syncFileFromDisk(absPath);
    try {
      const body = await this.request("quickinfo", { file: absPath, line, offset: column });
      if (!body) return null;
      const parts: string[] = [];
      if (typeof body.displayString === "string" && body.displayString.trim()) {
        parts.push(body.displayString.trim());
      }
      if (typeof body.documentation === "string" && body.documentation.trim()) {
        parts.push(body.documentation.trim());
      }
      return parts.length > 0 ? parts.join("\n\n") : null;
    } catch {
      return null;
    }
  }

  async diagnostics(absPath: string, opts?: { waitMs?: number; errorsOnly?: boolean }): Promise<LspDiagnosticItem[]> {
    await this.syncFileFromDisk(absPath);
    const [syntactic, semantic] = await Promise.all([
      this.request("syntacticDiagnosticsSync", { file: absPath, includeLinePosition: true }).catch(() => []),
      this.request("semanticDiagnosticsSync", { file: absPath, includeLinePosition: true }).catch(() => [])
    ]);
    const displayPath = toDisplayPath(this.workspaceRoot, absPath);
    const all = [...(Array.isArray(syntactic) ? syntactic : []), ...(Array.isArray(semantic) ? semantic : [])];
    const out: LspDiagnosticItem[] = [];
    for (const d of all) {
      if (!d || typeof d !== "object") continue;
      const cat = String(d.category || "error").toLowerCase();
      const severity: "error" | "warning" | "info" =
        cat === "error" ? "error" : cat === "warning" ? "warning" : "info";
      if (opts?.errorsOnly && severity !== "error") continue;
      const code = d.code !== undefined ? `TS${d.code}` : undefined;
      const message =
        typeof d.text === "string"
          ? d.text
          : typeof d.message === "string"
            ? d.message
            : "TypeScript diagnostic";
      out.push({
        path: displayPath,
        line: Number(d.startLocation?.line ?? d.start?.line ?? 1),
        column: Number(d.startLocation?.offset ?? d.start?.offset ?? 1),
        severity,
        ...(code ? { code } : {}),
        message,
        fingerprint: diagnosticFingerprint(code, message)
      });
    }
    return out;
  }

  async dispose(): Promise<void> {
    this.alive = false;
    const child = this.child;
    const pid = child?.pid;
    const waitClosed =
      child && child.exitCode === null && child.signalCode === null
        ? new Promise<void>((resolveWait) => {
            const timer = setTimeout(resolveWait, 1500);
            timer.unref();
            child.once("close", () => {
              clearTimeout(timer);
              resolveWait();
            });
          })
        : null;
    try {
      if (child?.stdin?.writable) {
        this.sendNoReply("exit", {});
        child.stdin.end();
      }
    } catch {
      // ignore
    }
    if (pid) killPidTree(pid);
    if (waitClosed) await waitClosed;
    this.child = null;
    this.openedFiles.clear();
  }
}

const LSP_SYMBOL_KINDS: Record<number, string> = {
  1: "file", 2: "module", 3: "namespace", 4: "package", 5: "class", 6: "method",
  7: "property", 8: "field", 9: "constructor", 10: "enum", 11: "interface", 12: "function",
  13: "variable", 14: "constant", 15: "string", 16: "number", 17: "boolean", 18: "array",
  19: "object", 20: "key", 21: "null", 22: "enumMember", 23: "struct", 24: "event",
  25: "operator", 26: "typeParameter"
};

/**
 * Standard LSP 3.17 JSON-RPC 2.0 stdio driver for Python, Go, Rust, C/C++, Java, and custom servers.
 */
class JsonRpcLspDriver implements LspSessionDriver {
  readonly protocol = "lsp" as const;
  readonly languageId: string;
  readonly workspaceRoot: string;
  readonly label: string;
  lastUsedAt = Date.now();

  private child: ChildProcess | null = null;
  private alive = false;
  private nextId = 0;
  private readonly parser = new ContentLengthParser();
  private readonly pending = new Map<
    number,
    { resolve: (val: any) => void; reject: (err: Error) => void; timer: NodeJS.Timeout }
  >();
  private readonly openedDocs = new Map<string, { version: number; text: string }>();
  private readonly publishedDiags = new Map<string, { revision: number; items: LspDiagnosticItem[] }>();
  private readonly diagWaiters = new Map<string, Set<() => void>>();

  constructor(private readonly server: ResolvedLanguageServer, workspaceRoot: string) {
    this.languageId = server.languageId;
    this.workspaceRoot = workspaceRoot;
    this.label = server.label;
  }

  get pid(): number | undefined {
    return this.child?.pid;
  }

  isAlive(): boolean {
    return this.alive && Boolean(this.child && !this.child.killed && this.child.exitCode === null);
  }

  private writeFrame(payload: Record<string, unknown>): void {
    if (!this.isAlive() || !this.child?.stdin?.writable) return;
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    const header = Buffer.from(`Content-Length: ${body.byteLength}\r\n\r\n`, "ascii");
    this.child.stdin.write(Buffer.concat([header, body]));
  }

  private request(method: string, params: unknown, timeoutMs = REQUEST_TIMEOUT_MS): Promise<any> {
    if (!this.isAlive() || !this.child?.stdin?.writable) {
      return Promise.reject(new Error(`LSP ${this.label} is not running`));
    }
    const id = ++this.nextId;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectReq(new Error(`LSP ${method} timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve: resolveReq, reject: rejectReq, timer });
      this.writeFrame({ jsonrpc: "2.0", id, method, params });
    });
  }

  private notify(method: string, params: unknown): void {
    this.writeFrame({ jsonrpc: "2.0", method, params });
  }

  private mapRawDiagnostics(uri: string, rawList: unknown[]): LspDiagnosticItem[] {
    let absPath = uri;
    try {
      if (uri.startsWith("file://")) absPath = fileURLToPath(uri);
    } catch {
      // keep raw
    }
    const displayPath = toDisplayPath(this.workspaceRoot, absPath);
    const out: LspDiagnosticItem[] = [];
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const d = item as Record<string, any>;
      const sevNum = Number(d.severity ?? 1);
      const severity: "error" | "warning" | "info" =
        sevNum === 1 ? "error" : sevNum === 2 ? "warning" : "info";
      const code = d.code !== undefined && d.code !== null ? String(d.code) : undefined;
      const message = typeof d.message === "string" ? d.message : "Diagnostic";
      out.push({
        path: displayPath,
        line: Number(d.range?.start?.line ?? 0) + 1,
        column: Number(d.range?.start?.character ?? 0) + 1,
        severity,
        ...(code ? { code } : {}),
        message,
        fingerprint: diagnosticFingerprint(code, message)
      });
    }
    return out;
  }

  async start(): Promise<void> {
    if (this.isAlive()) return;
    const child = spawn(this.server.command, this.server.args, {
      cwd: this.workspaceRoot,
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true
    });
    this.child = child;
    this.alive = true;

    child.stdout?.on("data", (chunk: Buffer) => {
      this.parser.push(chunk, (msg) => {
        // Server-initiated request -> reply with null so server doesn't hang
        if (typeof msg.id === "number" && typeof msg.method === "string") {
          this.writeFrame({ jsonrpc: "2.0", id: msg.id, result: null });
          return;
        }
        if (typeof msg.id === "number") {
          const entry = this.pending.get(msg.id);
          if (!entry) return;
          this.pending.delete(msg.id);
          clearTimeout(entry.timer);
          if (msg.error && typeof msg.error === "object") {
            const errObj = msg.error as Record<string, unknown>;
            entry.reject(new Error(typeof errObj.message === "string" ? errObj.message : "LSP request failed"));
          } else {
            entry.resolve(msg.result);
          }
          return;
        }
        if (msg.method === "textDocument/publishDiagnostics" && msg.params && typeof msg.params === "object") {
          const p = msg.params as { uri?: string; diagnostics?: unknown[] };
          if (typeof p.uri === "string" && Array.isArray(p.diagnostics)) {
            const prevRev = this.publishedDiags.get(p.uri)?.revision ?? 0;
            this.publishedDiags.set(p.uri, {
              revision: prevRev + 1,
              items: this.mapRawDiagnostics(p.uri, p.diagnostics)
            });
            const waiters = this.diagWaiters.get(p.uri);
            if (waiters) {
              for (const wake of [...waiters]) wake();
              this.diagWaiters.delete(p.uri);
            }
          }
        }
      });
    });

    child.on("exit", () => {
      this.alive = false;
      for (const [, p] of this.pending) {
        clearTimeout(p.timer);
        p.reject(new Error(`LSP ${this.label} exited`));
      }
      this.pending.clear();
      this.openedDocs.clear();
    });

    child.on("error", () => {
      this.alive = false;
    });

    const rootUri = pathToFileURL(this.workspaceRoot).href;
    await this.request("initialize", {
      processId: process.pid,
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: basename(this.workspaceRoot) }],
      capabilities: {
        textDocument: {
          synchronization: { didSave: true },
          hover: { contentFormat: ["markdown", "plaintext"] },
          definition: { linkSupport: true },
          references: {},
          documentSymbol: { hierarchicalDocumentSymbolSupport: true },
          publishDiagnostics: {}
        },
        workspace: {
          symbol: {}
        }
      }
    });
    this.notify("initialized", {});
  }

  async syncFileFromDisk(absPath: string): Promise<void> {
    this.lastUsedAt = Date.now();
    const uri = pathToFileURL(absPath).href;
    const text = readSafeFileText(absPath);
    if (text === null) {
      if (this.openedDocs.has(uri)) {
        this.notify("textDocument/didClose", { textDocument: { uri } });
        this.openedDocs.delete(uri);
      }
      return;
    }
    const existing = this.openedDocs.get(uri);
    if (!existing) {
      this.openedDocs.set(uri, { version: 1, text });
      this.notify("textDocument/didOpen", {
        textDocument: { uri, languageId: this.languageId, version: 1, text }
      });
    } else if (existing.text !== text) {
      const nextVersion = existing.version + 1;
      this.openedDocs.set(uri, { version: nextVersion, text });
      this.notify("textDocument/didChange", {
        textDocument: { uri, version: nextVersion },
        contentChanges: [{ text }]
      });
      this.notify("textDocument/didSave", { textDocument: { uri }, text });
    }
  }

  private normalizeLocations(result: unknown, limit: number): LspLocation[] {
    const rawList = Array.isArray(result) ? result : result ? [result] : [];
    const out: LspLocation[] = [];
    for (const item of rawList) {
      if (out.length >= limit) break;
      if (!item || typeof item !== "object") continue;
      const loc = item as Record<string, any>;
      const uri = typeof loc.targetUri === "string" ? loc.targetUri : typeof loc.uri === "string" ? loc.uri : "";
      const range = loc.targetSelectionRange ?? loc.targetRange ?? loc.range;
      if (!uri || !range?.start) continue;
      let file = uri;
      try {
        if (uri.startsWith("file://")) file = fileURLToPath(uri);
      } catch {
        continue;
      }
      const line = Number(range.start.line ?? 0) + 1;
      const column = Number(range.start.character ?? 0) + 1;
      out.push({
        path: toDisplayPath(this.workspaceRoot, file),
        line,
        column,
        preview: readSourceLinePreview(file, line)
      });
    }
    return out;
  }

  async definition(absPath: string, line: number, column: number): Promise<LspLocation[]> {
    await this.syncFileFromDisk(absPath);
    const res = await this.request("textDocument/definition", {
      textDocument: { uri: pathToFileURL(absPath).href },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) }
    });
    return this.normalizeLocations(res, 50);
  }

  async references(absPath: string, line: number, column: number, limit: number): Promise<LspLocation[]> {
    await this.syncFileFromDisk(absPath);
    const res = await this.request("textDocument/references", {
      textDocument: { uri: pathToFileURL(absPath).href },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) },
      context: { includeDeclaration: true }
    });
    return this.normalizeLocations(res, limit);
  }

  async symbols(absPath: string | undefined, query: string | undefined, limit: number): Promise<LspSymbolItem[]> {
    this.lastUsedAt = Date.now();
    const q = (query ?? "").trim().toLowerCase();
    if (absPath) {
      await this.syncFileFromDisk(absPath);
      const res = await this.request("textDocument/documentSymbol", {
        textDocument: { uri: pathToFileURL(absPath).href }
      });
      if (!Array.isArray(res)) return [];
      const out: LspSymbolItem[] = [];
      const displayPath = toDisplayPath(this.workspaceRoot, absPath);
      const walk = (item: any, container?: string) => {
        if (!item || out.length >= limit) return;
        const name = typeof item.name === "string" ? item.name : "";
        const range = item.selectionRange ?? item.range ?? item.location?.range;
        if (name && (!q || name.toLowerCase().includes(q))) {
          out.push({
            name,
            kind: LSP_SYMBOL_KINDS[Number(item.kind)] ?? "symbol",
            path: displayPath,
            line: Number(range?.start?.line ?? 0) + 1,
            column: Number(range?.start?.character ?? 0) + 1,
            ...(container || item.containerName ? { containerName: container || item.containerName } : {})
          });
        }
        if (Array.isArray(item.children)) {
          for (const child of item.children) walk(child, name || container);
        }
      };
      for (const item of res) walk(item);
      return out;
    }

    const res = await this.request("workspace/symbol", { query: (query ?? "").trim() });
    if (!Array.isArray(res)) return [];
    const out: LspSymbolItem[] = [];
    for (const item of res.slice(0, limit)) {
      if (!item || typeof item !== "object") continue;
      const uri = typeof item.location?.uri === "string" ? item.location.uri : "";
      let file = uri;
      try {
        if (uri.startsWith("file://")) file = fileURLToPath(uri);
      } catch {
        // ignore
      }
      out.push({
        name: String(item.name || ""),
        kind: LSP_SYMBOL_KINDS[Number(item.kind)] ?? "symbol",
        path: file ? toDisplayPath(this.workspaceRoot, file) : "",
        line: Number(item.location?.range?.start?.line ?? 0) + 1,
        column: Number(item.location?.range?.start?.character ?? 0) + 1,
        ...(typeof item.containerName === "string" && item.containerName ? { containerName: item.containerName } : {})
      });
    }
    return out;
  }

  async hover(absPath: string, line: number, column: number): Promise<string | null> {
    await this.syncFileFromDisk(absPath);
    const res = await this.request("textDocument/hover", {
      textDocument: { uri: pathToFileURL(absPath).href },
      position: { line: Math.max(0, line - 1), character: Math.max(0, column - 1) }
    });
    if (!res || !res.contents) return null;
    const contents = res.contents;
    if (typeof contents === "string") return contents.trim() || null;
    if (Array.isArray(contents)) {
      const joined = contents
        .map((c) => (typeof c === "string" ? c : typeof c?.value === "string" ? c.value : ""))
        .filter(Boolean)
        .join("\n\n")
        .trim();
      return joined || null;
    }
    if (typeof contents === "object" && typeof contents.value === "string") {
      return contents.value.trim() || null;
    }
    return null;
  }

  async diagnostics(absPath: string, opts?: { waitMs?: number; errorsOnly?: boolean }): Promise<LspDiagnosticItem[]> {
    const uri = pathToFileURL(absPath).href;
    const prevRev = this.publishedDiags.get(uri)?.revision ?? 0;
    await this.syncFileFromDisk(absPath);

    // Prefer LSP 3.17 pull diagnostics when supported; fall back to waiting briefly for push diagnostics.
    try {
      const pull = await this.request("textDocument/diagnostic", { textDocument: { uri } }, 2000);
      if (pull && Array.isArray(pull.items)) {
        const mapped = this.mapRawDiagnostics(uri, pull.items);
        return opts?.errorsOnly ? mapped.filter((d) => d.severity === "error") : mapped;
      }
    } catch {
      // Server uses push publishDiagnostics
    }

    const waitMs = Math.min(1200, Math.max(100, opts?.waitMs ?? POST_EDIT_DIAG_WAIT_MS));
    if ((this.publishedDiags.get(uri)?.revision ?? 0) <= prevRev) {
      await new Promise<void>((resolveWait) => {
        const timer = setTimeout(() => {
          this.diagWaiters.get(uri)?.delete(wake);
          resolveWait();
        }, waitMs);
        const wake = () => {
          clearTimeout(timer);
          resolveWait();
        };
        const set = this.diagWaiters.get(uri) ?? new Set<() => void>();
        set.add(wake);
        this.diagWaiters.set(uri, set);
      });
    }

    const items = this.publishedDiags.get(uri)?.items ?? [];
    return opts?.errorsOnly ? items.filter((d) => d.severity === "error") : items;
  }

  async dispose(): Promise<void> {
    this.alive = false;
    const child = this.child;
    const pid = child?.pid;
    const waitClosed =
      child && child.exitCode === null && child.signalCode === null
        ? new Promise<void>((resolveWait) => {
            const timer = setTimeout(resolveWait, 1500);
            timer.unref();
            child.once("close", () => {
              clearTimeout(timer);
              resolveWait();
            });
          })
        : null;
    try {
      if (child?.stdin?.writable) {
        await this.request("shutdown", null, 1500).catch(() => {});
        this.notify("exit", null);
        child.stdin.end();
      }
    } catch {
      // ignore
    }
    if (pid) killPidTree(pid);
    if (waitClosed) await waitClosed;
    this.child = null;
    this.openedDocs.clear();
  }
}

/**
 * Daemon-level lazy-started LSP server pool keyed by `(canonicalWorkspaceRoot, languageId)`.
 * Shares one server across sessions in the same workspace while isolating independent Git Worktrees,
 * auto-reaps idle servers after 10 minutes, and degrades silently when a server is absent.
 */
export class LspManager {
  private readonly drivers = new Map<string, LspSessionDriver>();
  private readonly starting = new Map<string, Promise<LspSessionDriver | null>>();
  private readonly idleReapMs: number;
  private readonly agentDirOverride?: string;
  private reapTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(options?: { agentDirOverride?: string; idleReapMs?: number }) {
    this.agentDirOverride = options?.agentDirOverride;
    this.idleReapMs = options?.idleReapMs ?? DEFAULT_IDLE_REAP_MS;
    const interval = Math.min(60_000, Math.max(500, Math.floor(this.idleReapMs / 2)));
    this.reapTimer = setInterval(() => {
      void this.reapIdleDrivers();
    }, interval);
    this.reapTimer.unref();
  }

  private canonicalRoot(dir: string): string {
    try {
      return realpathSync.native ? realpathSync.native(dir) : realpathSync(dir);
    } catch {
      return resolve(dir);
    }
  }

  private resolveConfinedFile(rawPath: string, cwd: string, authorizedRoots: readonly string[]): string | null {
    if (!rawPath || typeof rawPath !== "string" || rawPath.includes("\0")) return null;
    const roots = (authorizedRoots.length > 0 ? authorizedRoots : [cwd]).map((r) => this.canonicalRoot(r));
    const candidate = resolve(cwd, rawPath);
    if (!existsSync(candidate)) return null;
    let realTarget: string;
    try {
      const st = lstatSync(candidate);
      if (!st.isFile()) return null;
      realTarget = realpathSync.native ? realpathSync.native(candidate) : realpathSync(candidate);
    } catch {
      return null;
    }
    if (!roots.some((root) => isPathInsideDir(root, realTarget))) return null;
    if (BLOCKED_SECRET_BASENAMES.has(basename(realTarget).toLowerCase())) return null;
    return realTarget;
  }

  private async getOrStartDriver(workspaceRoot: string, languageId: string): Promise<LspSessionDriver | null> {
    if (this.disposed) return null;
    const settings = readLspSettings(this.agentDirOverride);
    if (!settings.enabled) return null;

    const canonicalWs = this.canonicalRoot(workspaceRoot);
    const key = `${canonicalWs}\0${languageId}`;
    const existing = this.drivers.get(key);
    if (existing?.isAlive()) {
      existing.lastUsedAt = Date.now();
      return existing;
    }
    if (existing) {
      this.drivers.delete(key);
    }

    const inflight = this.starting.get(key);
    if (inflight) return inflight;

    const resolved = resolveLanguageServer(languageId, canonicalWs, settings);
    if (!resolved) return null;

    const boot = (async (): Promise<LspSessionDriver | null> => {
      const driver =
        resolved.protocol === "tsserver"
          ? new TsServerDriver(resolved, canonicalWs)
          : new JsonRpcLspDriver(resolved, canonicalWs);
      try {
        await driver.start();
        if (this.disposed) {
          await driver.dispose();
          return null;
        }
        this.drivers.set(key, driver);
        return driver;
      } catch {
        await driver.dispose().catch(() => {});
        return null;
      } finally {
        this.starting.delete(key);
      }
    })();

    this.starting.set(key, boot);
    return boot;
  }

  async reapIdleDrivers(now = Date.now()): Promise<number> {
    let reaped = 0;
    for (const [key, driver] of [...this.drivers.entries()]) {
      if (!driver.isAlive() || now - driver.lastUsedAt >= this.idleReapMs) {
        this.drivers.delete(key);
        await driver.dispose().catch(() => {});
        reaped++;
      }
    }
    return reaped;
  }

  getActiveInstances(): LspActiveInstanceInfo[] {
    const now = Date.now();
    const out: LspActiveInstanceInfo[] = [];
    for (const driver of this.drivers.values()) {
      if (!driver.isAlive()) continue;
      out.push({
        workspaceRoot: driver.workspaceRoot,
        languageId: driver.languageId,
        label: driver.label,
        protocol: driver.protocol,
        pid: driver.pid,
        idleMs: Math.max(0, now - driver.lastUsedAt)
      });
    }
    return out;
  }

  getOverview(workspaceRoot?: string): LspOverviewPayload {
    return {
      settings: readLspSettings(this.agentDirOverride),
      servers: probeAllLanguageServers(workspaceRoot, this.agentDirOverride),
      activeInstances: this.getActiveInstances()
    };
  }

  async handleBridgeRequest(
    req: LspBridgeRequest,
    context: { cwd: string; authorizedRoots: readonly string[] }
  ): Promise<LspBridgeResponse> {
    const settings = readLspSettings(this.agentDirOverride);
    if (!settings.enabled) {
      return { ok: true, available: false, skipped: true, text: "LSP code intelligence is disabled in settings." };
    }

    const cwd = this.canonicalRoot(context.cwd);
    const limit = Math.max(1, Math.min(200, Number(req.limit) || 50));

    // Pre-edit / post-edit incremental diagnostics hooks
    if (req.op === "pre_edit" || req.op === "post_edit") {
      if (!settings.postEditDiagnostics || !req.path) {
        return { ok: true, available: false, skipped: true };
      }
      const absPath = this.resolveConfinedFile(req.path, cwd, context.authorizedRoots);
      if (!absPath) return { ok: true, available: false, skipped: true };
      const languageId = detectLanguageForFile(absPath, settings);
      if (!languageId) return { ok: true, available: false, skipped: true };
      const driver = await this.getOrStartDriver(cwd, languageId);
      if (!driver) return { ok: true, available: false, skipped: true, languageId };

      try {
        const errors = await driver.diagnostics(absPath, {
          waitMs: POST_EDIT_DIAG_WAIT_MS,
          errorsOnly: true
        });
        if (req.op === "pre_edit") {
          return {
            ok: true,
            available: true,
            languageId,
            serverLabel: driver.label,
            baselineCounts: countDiagnosticFingerprints(errors)
          };
        }
        const newErrors = diffNewlyIntroducedErrors(req.baselineCounts, errors);
        return {
          ok: true,
          available: true,
          languageId,
          serverLabel: driver.label,
          newErrors
        };
      } catch {
        return { ok: true, available: false, skipped: true, languageId };
      }
    }

    // Explicit `lsp` tool action
    const action = req.action;
    if (!action) {
      return { ok: false, available: false, error: "Missing `action` parameter." };
    }

    if (action === "symbols" && !req.path) {
      // Workspace symbol search: try active workspace language or default to TypeScript
      const langId =
        this.getActiveInstances().find((inst) => inst.workspaceRoot === cwd)?.languageId ?? "typescript";
      const driver = await this.getOrStartDriver(cwd, langId);
      if (!driver) {
        return {
          ok: true,
          available: false,
          languageId: langId,
          symbols: [],
          text: `No language server available for workspace symbol search (${langId}). Fall back to grep/find.`
        };
      }
      const symbols = await driver.symbols(undefined, req.query, limit);
      return {
        ok: true,
        available: true,
        languageId: langId,
        serverLabel: driver.label,
        symbols,
        text: formatSymbolsText(symbols, req.query)
      };
    }

    if (!req.path) {
      return { ok: false, available: false, error: `Action '${action}' requires a workspace file 'path'.` };
    }

    const absPath = this.resolveConfinedFile(req.path, cwd, context.authorizedRoots);
    if (!absPath) {
      return { ok: false, available: false, error: `File not found or outside authorized workspace roots: ${req.path}` };
    }

    const languageId = detectLanguageForFile(absPath, settings);
    if (!languageId) {
      return {
        ok: true,
        available: false,
        text: `No LSP language mapping for ${req.path}. Fall back to grep/read.`
      };
    }

    const driver = await this.getOrStartDriver(cwd, languageId);
    if (!driver) {
      return {
        ok: true,
        available: false,
        languageId,
        text: `Language server for '${languageId}' is not installed. Fall back to grep/read.`
      };
    }

    const line = Math.max(1, Math.floor(Number(req.line) || 1));
    const column = Math.max(1, Math.floor(Number(req.column) || 1));

    try {
      if (action === "definition") {
        const locations = await driver.definition(absPath, line, column);
        return {
          ok: true,
          available: true,
          languageId,
          serverLabel: driver.label,
          locations,
          text: formatLocationsText("Definitions", locations)
        };
      }
      if (action === "references") {
        const locations = await driver.references(absPath, line, column, limit);
        return {
          ok: true,
          available: true,
          languageId,
          serverLabel: driver.label,
          locations,
          text: formatLocationsText("References", locations)
        };
      }
      if (action === "symbols") {
        const symbols = await driver.symbols(absPath, req.query, limit);
        return {
          ok: true,
          available: true,
          languageId,
          serverLabel: driver.label,
          symbols,
          text: formatSymbolsText(symbols, req.path)
        };
      }
      if (action === "hover") {
        const hover = await driver.hover(absPath, line, column);
        return {
          ok: true,
          available: true,
          languageId,
          serverLabel: driver.label,
          hover,
          text: hover ?? `No hover information at ${toDisplayPath(cwd, absPath)}:${line}:${column}.`
        };
      }
      if (action === "diagnostics") {
        const diagnostics = await driver.diagnostics(absPath, { errorsOnly: false });
        return {
          ok: true,
          available: true,
          languageId,
          serverLabel: driver.label,
          diagnostics,
          text: formatDiagnosticsText(toDisplayPath(cwd, absPath), diagnostics)
        };
      }
      return { ok: false, available: true, error: `Unknown LSP action: ${String(action)}` };
    } catch (err) {
      return {
        ok: false,
        available: true,
        languageId,
        serverLabel: driver.label,
        error: err instanceof Error ? err.message : "LSP operation failed"
      };
    }
  }

  /** Stops all warm language server drivers without permanently disposing the manager. */
  async stopAllDrivers(): Promise<void> {
    const drivers = [...this.drivers.values()];
    this.drivers.clear();
    await Promise.all(drivers.map((d) => d.dispose().catch(() => {})));
  }

  async shutdownAll(): Promise<void> {
    this.disposed = true;
    if (this.reapTimer) {
      clearInterval(this.reapTimer);
      this.reapTimer = null;
    }
    await this.stopAllDrivers();
  }
}

function formatLocationsText(heading: string, locations: readonly LspLocation[]): string {
  if (locations.length === 0) return `${heading}: none found.`;
  return [
    `${heading} (${locations.length}):`,
    ...locations.map(
      (loc) =>
        `- ${loc.path}:${loc.line}:${loc.column}${loc.isDefinition ? " [def]" : ""}${loc.preview ? `  ${loc.preview}` : ""}`
    )
  ].join("\n");
}

function formatSymbolsText(symbols: readonly LspSymbolItem[], scope?: string): string {
  if (symbols.length === 0) return `Symbols${scope ? ` (${scope})` : ""}: none found.`;
  return [
    `Symbols${scope ? ` (${scope})` : ""} (${symbols.length}):`,
    ...symbols.map(
      (sym) =>
        `- [${sym.kind}] ${sym.containerName ? `${sym.containerName}.` : ""}${sym.name} (${sym.path}:${sym.line}:${sym.column})`
    )
  ].join("\n");
}

function formatDiagnosticsText(displayPath: string, diagnostics: readonly LspDiagnosticItem[]): string {
  if (diagnostics.length === 0) return `Diagnostics (${displayPath}): 0 issues.`;
  return [
    `Diagnostics (${displayPath}, ${diagnostics.length} issue(s)):`,
    ...diagnostics.map(
      (d) => `- [${d.severity}] ${d.path}:${d.line}:${d.column}${d.code ? ` [${d.code}]` : ""} ${d.message}`
    )
  ].join("\n");
}
