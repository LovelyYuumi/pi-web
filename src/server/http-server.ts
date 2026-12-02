import { existsSync, readFileSync, statSync } from "node:fs";
import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { dirname, extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import type {
  DaemonStatusPayload,
  ExtensionDialogResponsePayload,
  ImageContent,
  ThinkingLevel
} from "../shared/types.js";
import { parseCookieHeader, type AuthManager, type BrowserSession } from "./auth.js";
import type { RuntimeManager } from "./runtime-manager.js";
import { isAllowedHost, isAllowedOrigin, PiWebWsServer } from "./ws-server.js";

const MAX_JSON_BODY_BYTES = 12 * 1024 * 1024; // Allow base64 image attachments up to ~8MB

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8"
};

export interface HttpServerOptions {
  host?: string;
  preferredPort: number;
  strictPort?: boolean;
  instanceId: string;
  startedAt: string;
  piBin: string;
  piVersion: string;
  auth: AuthManager;
  runtimes: RuntimeManager;
  webDistDir?: string;
  onRequestStop: () => Promise<void>;
}

function sendJson(res: ServerResponse, status: number, body: unknown, extraHeaders?: Record<string, string>): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    ...extraHeaders
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.byteLength;
    if (total > MAX_JSON_BODY_BYTES) {
      throw new Error("请求体过大");
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object") {
    throw new Error("请求体必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

function defaultWebDistDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  // Compiled: dist/server/http-server.js -> dist/web
  const compiledCandidate = resolve(here, "..", "web");
  if (existsSync(join(compiledCandidate, "index.html"))) {
    return compiledCandidate;
  }
  // Source fallback (e.g., vitest running TS directly from src/server/)
  return resolve(here, "..", "..", "dist", "web");
}

export class PiWebHttpServer {
  private server: http.Server;
  private wsServer: PiWebWsServer;
  private options: HttpServerOptions;
  private boundPort = 0;
  private readonly webDistDir: string;

  constructor(options: HttpServerOptions) {
    this.options = options;
    this.webDistDir = options.webDistDir || defaultWebDistDir();
    this.wsServer = new PiWebWsServer(options.auth, options.runtimes, () => this.boundPort);
    this.server = http.createServer((req, res) => {
      void this.handleRequest(req, res);
    });
    this.server.on("upgrade", (req, socket, head) => {
      this.wsServer.handleUpgrade(req, socket, head);
    });
  }

  get port(): number {
    return this.boundPort;
  }

  get baseUrl(): string {
    return `http://127.0.0.1:${this.boundPort}`;
  }

  async listen(): Promise<number> {
    const host = "127.0.0.1";
    const tryListen = (port: number): Promise<number> =>
      new Promise((resolvePort, reject) => {
        const onError = (err: NodeJS.ErrnoException) => {
          this.server.off("listening", onListening);
          reject(err);
        };
        const onListening = () => {
          this.server.off("error", onError);
          const addr = this.server.address();
          resolvePort(typeof addr === "object" && addr ? addr.port : port);
        };
        this.server.once("error", onError);
        this.server.once("listening", onListening);
        this.server.listen(port, host);
      });

    if (this.options.strictPort) {
      this.boundPort = await tryListen(this.options.preferredPort);
      return this.boundPort;
    }

    const startPort = this.options.preferredPort;
    for (let offset = 0; offset < 20; offset++) {
      try {
        this.boundPort = await tryListen(startPort + offset);
        return this.boundPort;
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE") {
          throw err;
        }
      }
    }
    this.boundPort = await tryListen(0);
    return this.boundPort;
  }

  async close(): Promise<void> {
    this.wsServer.closeAll();
    await new Promise<void>((resolveClose) => {
      this.server.close(() => resolveClose());
    });
  }

  private getCspHeader(): string {
    const port = this.boundPort;
    return [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self'",
      "img-src 'self' data: blob:",
      `connect-src 'self' ws://127.0.0.1:${port} ws://localhost:${port}`,
      "object-src 'none'",
      "base-uri 'none'",
      "frame-ancestors 'none'"
    ].join("; ");
  }

  private getStatusPayload(): DaemonStatusPayload {
    return {
      running: true,
      pid: process.pid,
      port: this.boundPort,
      url: this.baseUrl,
      piBin: this.options.piBin,
      piVersion: this.options.piVersion,
      startedAt: this.options.startedAt,
      idleTimeoutMs: this.options.runtimes.options.idleTimeoutMs,
      projects: this.options.runtimes.getProjects(),
      activeSessions: this.options.runtimes.getActiveSummaries(),
      busySessions: this.options.runtimes.getBusySummaries()
    };
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      const hostHeader = req.headers.host;
      if (!isAllowedHost(hostHeader, this.boundPort)) {
        sendJson(res, 403, { error: "Forbidden host" });
        return;
      }

      const url = new URL(req.url || "/", this.baseUrl);
      const path = url.pathname;
      const method = (req.method || "GET").toUpperCase();

      if (path.startsWith("/internal/")) {
        await this.handleInternal(req, res, path, method);
        return;
      }

      if (path.startsWith("/api/")) {
        await this.handleApi(req, res, url, path, method);
        return;
      }

      this.serveStatic(res, path, method);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "服务器内部错误";
      sendJson(res, 500, { error: msg });
    }
  }

  private async handleInternal(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
    method: string
  ): Promise<void> {
    // Internal CLI endpoints must never be callable from a browser context
    if (req.headers.origin) {
      sendJson(res, 403, { error: "Origin forbidden on internal endpoints" });
      return;
    }

    const tokenHeader = req.headers["x-pi-web-control"];
    const token = typeof tokenHeader === "string" ? tokenHeader : undefined;
    if (!this.options.auth.verifyControlToken(token)) {
      sendJson(res, 401, { error: "Unauthorized control token" });
      return;
    }

    if (method === "GET" && path === "/internal/health") {
      sendJson(res, 200, {
        ok: true,
        instanceId: this.options.instanceId,
        pid: process.pid,
        port: this.boundPort,
        piBin: this.options.piBin,
        piVersion: this.options.piVersion
      });
      return;
    }

    if (method === "GET" && path === "/internal/status") {
      sendJson(res, 200, this.getStatusPayload());
      return;
    }

    if (method === "POST" && path === "/internal/open-project") {
      const body = await readJsonBody(req);
      const cwd = typeof body.cwd === "string" ? body.cwd : "";
      if (!cwd) {
        sendJson(res, 400, { error: "缺少 cwd" });
        return;
      }
      const project = this.options.runtimes.registerProject(cwd);
      const handoff = this.options.auth.mintHandoff(project.projectId);
      sendJson(res, 200, {
        project,
        handoffCode: handoff.handoffCode,
        pairingCode: handoff.pairingCode,
        expiresAt: handoff.expiresAt,
        url: this.baseUrl
      });
      return;
    }

    if (method === "POST" && path === "/internal/shutdown") {
      const body = await readJsonBody(req);
      const force = Boolean(body.force);
      const busy = this.options.runtimes.getBusySummaries();
      if (busy.length > 0 && !force) {
        sendJson(res, 409, {
          error: "仍有运行中或等待确认的任务，请确认后传入 force 停止。",
          busySessions: busy
        });
        return;
      }
      sendJson(res, 200, { stopping: true, busySessions: busy });
      setImmediate(() => {
        void this.options.onRequestStop();
      });
      return;
    }

    sendJson(res, 404, { error: "Internal endpoint not found" });
  }

  private authenticateBrowser(req: IncomingMessage, method: string): { session: BrowserSession } | { status: number; error: string } {
    if (method !== "GET" && method !== "HEAD") {
      if (!isAllowedOrigin(req.headers.origin, this.boundPort)) {
        return { status: 403, error: "不允许的请求来源 (Origin)" };
      }
    } else if (req.headers.origin && !isAllowedOrigin(req.headers.origin, this.boundPort)) {
      return { status: 403, error: "不允许的请求来源 (Origin)" };
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const session = this.options.auth.getBrowserSession(cookies.pi_web_sid);
    if (!session) {
      return { status: 401, error: "未授权访问，请通过本机终端运行 pi-web 或输入一次性配对码。" };
    }

    if (method !== "GET" && method !== "HEAD") {
      const csrf = typeof req.headers["x-pi-web-csrf"] === "string" ? req.headers["x-pi-web-csrf"] : undefined;
      if (!this.options.auth.verifyCsrf(session, csrf)) {
        return { status: 403, error: "CSRF 校验失败" };
      }
    }

    return { session };
  }

  private async handleApi(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
    path: string,
    method: string
  ): Promise<void> {
    if (path === "/api/auth/exchange" && method === "POST") {
      if (!isAllowedOrigin(req.headers.origin, this.boundPort)) {
        sendJson(res, 403, { error: "不允许的请求来源 (Origin)" });
        return;
      }
      const body = await readJsonBody(req);
      const code = typeof body.code === "string" ? body.code : "";
      const exchanged = this.options.auth.exchangeCode(code);
      if (!exchanged) {
        sendJson(res, 401, { error: "授权码无效或已过期，请在终端重新运行 pi-web 获取新链接或配对码。" });
        return;
      }
      const cookie = `pi_web_sid=${encodeURIComponent(exchanged.session.sessionId)}; HttpOnly; SameSite=Strict; Path=/`;
      sendJson(
        res,
        200,
        {
          authenticated: true,
          csrfToken: exchanged.session.csrfToken,
          projectId: exchanged.projectId
        },
        { "Set-Cookie": cookie }
      );
      return;
    }

    if (path === "/api/auth/session" && method === "GET") {
      if (req.headers.origin && !isAllowedOrigin(req.headers.origin, this.boundPort)) {
        sendJson(res, 403, { error: "不允许的请求来源 (Origin)" });
        return;
      }
      const cookies = parseCookieHeader(req.headers.cookie);
      const session = this.options.auth.getBrowserSession(cookies.pi_web_sid);
      if (!session) {
        sendJson(res, 200, { authenticated: false });
        return;
      }
      sendJson(res, 200, { authenticated: true, csrfToken: session.csrfToken });
      return;
    }

    const authResult = this.authenticateBrowser(req, method);
    if ("error" in authResult) {
      sendJson(res, authResult.status, { error: authResult.error });
      return;
    }

    if (path === "/api/service/status" && method === "GET") {
      sendJson(res, 200, this.getStatusPayload());
      return;
    }

    if (path === "/api/service/stop" && method === "POST") {
      const body = await readJsonBody(req);
      const confirmStop = Boolean(body.confirm);
      const busy = this.options.runtimes.getBusySummaries();
      if (!confirmStop) {
        sendJson(res, 400, { error: "停止服务需要明确确认", busySessions: busy });
        return;
      }
      if (busy.length > 0 && !body.force) {
        sendJson(res, 409, {
          error: "当前仍有运行中或等待确认的会话任务",
          busySessions: busy
        });
        return;
      }
      sendJson(res, 200, { stopping: true });
      setImmediate(() => {
        void this.options.onRequestStop();
      });
      return;
    }

    if (path === "/api/projects" && method === "GET") {
      sendJson(res, 200, {
        projects: this.options.runtimes.getProjects(),
        activeSessions: this.options.runtimes.getActiveSummaries()
      });
      return;
    }

    const projectSessionsMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions$/.exec(path);
    if (projectSessionsMatch && method === "GET") {
      const projectId = projectSessionsMatch[1]!;
      const project = this.options.runtimes.getProject(projectId);
      if (!project) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const sessions = this.options.runtimes.listSessionsForProject(projectId);
      sendJson(res, 200, { project: project.project, sessions });
      return;
    }

    const projectOpenMatch = /^\/api\/projects\/([a-f0-9]+)\/open$/.exec(path);
    if (projectOpenMatch && method === "POST") {
      const projectId = projectOpenMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const runtime = await this.options.runtimes.openProjectDefaultSession(projectId);
      sendJson(res, 200, { snapshot: runtime.getSnapshot() });
      return;
    }

    const projectNewMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions\/new$/.exec(path);
    if (projectNewMatch && method === "POST") {
      const projectId = projectNewMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const runtime = await this.options.runtimes.createDraftSession(projectId);
      sendJson(res, 200, { snapshot: runtime.getSnapshot() });
      return;
    }

    const projectResumeMatch = /^\/api\/projects\/([a-f0-9]+)\/sessions\/resume$/.exec(path);
    if (projectResumeMatch && method === "POST") {
      const projectId = projectResumeMatch[1]!;
      if (!this.options.runtimes.getProject(projectId)) {
        sendJson(res, 404, { error: `未知项目：${projectId}` });
        return;
      }
      const body = await readJsonBody(req);
      const sessionId = typeof body.sessionId === "string" ? body.sessionId : "";
      try {
        const runtime = await this.options.runtimes.resumeSession(projectId, sessionId);
        sendJson(res, 200, { snapshot: runtime.getSnapshot() });
      } catch (err) {
        sendJson(res, 404, { error: err instanceof Error ? err.message : "恢复会话失败" });
      }
      return;
    }

    const sessionActionMatch = /^\/api\/sessions\/([^/]+)\/([a-z-]+)(?:\/([^/]+))?$/.exec(path);
    if (sessionActionMatch) {
      const sessionKey = decodeURIComponent(sessionActionMatch[1]!);
      const action = sessionActionMatch[2]!;
      const subId = sessionActionMatch[3] ? decodeURIComponent(sessionActionMatch[3]) : undefined;
      const runtime = this.options.runtimes.getRuntime(sessionKey);
      if (!runtime) {
        sendJson(res, 404, { error: `会话不存在或未激活：${sessionKey}` });
        return;
      }

      if (action === "snapshot" && method === "GET") {
        await runtime.ensureStarted().catch(() => {});
        sendJson(res, 200, { snapshot: runtime.getSnapshot() });
        return;
      }

      if (action === "tool-output" && subId && method === "GET") {
        const offset = Number(url.searchParams.get("offset") || "0");
        const limit = Number(url.searchParams.get("limit") || "16384");
        const slice = runtime.getToolOutputSlice(subId, offset, limit);
        if (!slice) {
          sendJson(res, 404, { error: "未找到该工具输出记录" });
          return;
        }
        sendJson(res, 200, slice);
        return;
      }

      if (action === "prompt" && method === "POST") {
        const body = await readJsonBody(req);
        const message = typeof body.message === "string" ? body.message : "";
        if (!message.trim() && !Array.isArray(body.images)) {
          sendJson(res, 400, { error: "消息不能为空" });
          return;
        }
        const images = Array.isArray(body.images) ? (body.images as ImageContent[]) : undefined;
        const streamingBehavior =
          body.streamingBehavior === "steer" || body.streamingBehavior === "followUp"
            ? body.streamingBehavior
            : undefined;
        const clientRequestId = typeof body.clientRequestId === "string" ? body.clientRequestId : undefined;
        const result = await runtime.sendPrompt({ message, images, streamingBehavior, clientRequestId });
        sendJson(res, 200, result);
        return;
      }

      if (action === "abort" && method === "POST") {
        const cleared = await runtime.abortAndClearQueue();
        sendJson(res, 200, { ok: true, cleared });
        return;
      }

      if (action === "extension-ui" && method === "POST") {
        const body = await readJsonBody(req);
        const dialogId = typeof body.dialogId === "string" ? body.dialogId : "";
        let payload: ExtensionDialogResponsePayload;
        if (body.cancelled) {
          payload = { cancelled: true };
        } else if (typeof body.confirmed === "boolean") {
          payload = { confirmed: body.confirmed };
        } else if (typeof body.value === "string") {
          payload = { value: body.value };
        } else {
          sendJson(res, 400, { error: "无效的交互响应载荷" });
          return;
        }
        const ok = runtime.respondExtensionDialog(dialogId, payload);
        if (!ok) {
          sendJson(res, 409, { error: "交互请求已超时或已处理" });
          return;
        }
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === "model" && method === "POST") {
        const body = await readJsonBody(req);
        const provider = typeof body.provider === "string" ? body.provider : "";
        const modelId = typeof body.modelId === "string" ? body.modelId : "";
        const model = await runtime.setModel(provider, modelId);
        sendJson(res, 200, { model });
        return;
      }

      if (action === "thinking" && method === "POST") {
        const body = await readJsonBody(req);
        const level = typeof body.level === "string" ? (body.level as ThinkingLevel) : "off";
        const updated = await runtime.setThinkingLevel(level);
        sendJson(res, 200, { thinkingLevel: updated });
        return;
      }

      if (action === "name" && method === "POST") {
        const body = await readJsonBody(req);
        const name = typeof body.name === "string" ? body.name : "";
        await runtime.setSessionName(name);
        sendJson(res, 200, { ok: true });
        return;
      }

      if (action === "compact" && method === "POST") {
        const body = await readJsonBody(req);
        const customInstructions = typeof body.customInstructions === "string" ? body.customInstructions : undefined;
        await runtime.compact(customInstructions);
        sendJson(res, 200, { snapshot: runtime.getSnapshot() });
        return;
      }

      if (action === "recover" && method === "POST") {
        const snapshot = await runtime.recover();
        sendJson(res, 200, { snapshot });
        return;
      }
    }

    sendJson(res, 404, { error: "API route not found" });
  }

  private serveStatic(res: ServerResponse, reqPath: string, method: string): void {
    if (method !== "GET" && method !== "HEAD") {
      sendJson(res, 405, { error: "Method not allowed" });
      return;
    }

    const relPath = reqPath === "/" ? "index.html" : reqPath.replace(/^\/+/, "");
    const safeNorm = normalize(relPath).replace(/^(\.\.(\/|\\|$))+/, "");
    let filePath = resolve(this.webDistDir, safeNorm);

    if (!filePath.startsWith(resolve(this.webDistDir))) {
      sendJson(res, 403, { error: "Forbidden" });
      return;
    }

    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      // SPA fallback to index.html for unknown non-asset paths
      if (!extname(safeNorm)) {
        filePath = resolve(this.webDistDir, "index.html");
      } else {
        res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Not Found");
        return;
      }
    }

    if (!existsSync(filePath)) {
      res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("pi-web frontend build missing. Run `npm run build`.");
      return;
    }

    const ext = extname(filePath).toLowerCase();
    const mime = MIME_TYPES[ext] || "application/octet-stream";
    const isHtml = ext === ".html";
    const content = readFileSync(filePath);

    res.writeHead(200, {
      "Content-Type": mime,
      "Content-Security-Policy": this.getCspHeader(),
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "Cache-Control": isHtml ? "no-store" : "public, max-age=31536000, immutable"
    });
    if (method === "HEAD") {
      res.end();
    } else {
      res.end(content);
    }
  }
}
