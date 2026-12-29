import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type {
  WsServerMessage,
  WsTerminalServerMessage
} from "../shared/types.js";
import { parseCookieHeader, type AuthManager } from "./auth.js";
import type { RuntimeManager } from "./runtime-manager.js";
import type { TerminalManager } from "./terminal-manager.js";

const HIGH_WATER_BYTES = 1024 * 1024; // 1 MB per browser socket

interface ClientConn {
  ws: WebSocket;
  sessionKey: string;
  sessionId: string;
  needsResync: boolean;
  thinkingDeltas: boolean;
  release?: () => void;
}

export function isAllowedHost(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) return false;
  return hostHeader === `127.0.0.1:${port}` || hostHeader === `localhost:${port}`;
}

export function isAllowedOrigin(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) return false;
  return originHeader === `http://127.0.0.1:${port}` || originHeader === `http://localhost:${port}`;
}

export class PiWebWsServer {
  private wss: WebSocketServer;
  private clients = new Set<ClientConn>();
  private terminalClients = new Set<WebSocket>();
  private unsubBroadcast: () => void;
  private auth: AuthManager;
  private runtimes: RuntimeManager;
  private terminals?: TerminalManager;
  private getPort: () => number;

  constructor(
    auth: AuthManager,
    runtimes: RuntimeManager,
    getPort: () => number,
    terminals?: TerminalManager
  ) {
    this.auth = auth;
    this.runtimes = runtimes;
    this.getPort = getPort;
    this.terminals = terminals;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

    this.unsubBroadcast = this.runtimes.onBroadcast((msg) => {
      this.broadcast(msg);
    });
  }

  getClientCount(): number {
    return this.clients.size;
  }

  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const port = this.getPort();
    if (!isAllowedHost(req.headers.host, port) || !isAllowedOrigin(req.headers.origin, port)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const cookies = parseCookieHeader(req.headers.cookie);
    const session = this.auth.getBrowserSession(cookies.pi_web_sid);
    if (!session) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const url = new URL(req.url || "/", `http://127.0.0.1:${port}`);
    if (url.pathname === "/ws/terminal") {
      this.handleTerminalUpgrade(req, socket, head, url);
      return;
    }

    if (url.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const sessionKey = url.searchParams.get("sessionKey") || "";
    const isGlobalOnly = sessionKey === "__global__";
    const runtime = isGlobalOnly ? undefined : this.runtimes.getRuntime(sessionKey);
    if (!isGlobalOnly && !runtime) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const conn: ClientConn = {
        ws,
        sessionKey,
        sessionId: session.sessionId,
        needsResync: false,
        thinkingDeltas: url.searchParams.get("thinkingDelta") === "1"
      };
      this.clients.add(conn);
      if (!isGlobalOnly) this.runtimes.registerViewer(sessionKey);
      let viewerReleased = false;
      const releaseClient = () => {
        if (viewerReleased) return;
        viewerReleased = true;
        this.clients.delete(conn);
        if (!isGlobalOnly) this.runtimes.unregisterViewer(sessionKey);
      };
      conn.release = releaseClient;

      if (runtime) {
        void runtime
          .attachViewer(false)
          .catch(() => {
            // Even if crashed, still deliver current snapshot so UI shows interrupted/crash state
          })
          .finally(() => {
            if (ws.readyState === WebSocket.OPEN) {
              // The client already has the tail. Wait until subscribed before
              // requesting the full branch, so no updates fall between transports.
              if (url.searchParams.get("historyHttp") === "1" &&
                  (!runtime.isBusy || url.searchParams.get("streamHistory") === "1")) {
                this.sendRaw(conn, {type:"resync_required",sessionKey,reason:"initial_history"});
                return;
              }
              this.sendRaw(conn, {
                type: "snapshot",
                sessionKey,
                snapshot: runtime.getSnapshot()
              });
            }
          });
      }

      ws.on("message", (data) => {
        if (!this.auth.getBrowserSession(conn.sessionId)) {
          ws.close(4401, "Session expired or revoked");
          return;
        }
        try {
          const parsed = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
          if (parsed.type === "ping") {
            if (conn.needsResync && ws.bufferedAmount <= HIGH_WATER_BYTES) this.resync(conn);
            this.sendRaw(conn, { type: "pong" });
          } else if (parsed.type === "resync") {
            const rt = this.runtimes.getRuntime(conn.sessionKey);
            if (rt) {
              conn.needsResync = false;
              this.sendRaw(conn, {
                type: "snapshot",
                sessionKey: conn.sessionKey,
                snapshot: rt.getSnapshot()
              });
            }
          }
        } catch {
          // Ignore malformed client WS frames
        }
      });

      ws.on("close", releaseClient);

      ws.on("error", releaseClient);
    });
  }

  broadcast(msg: WsServerMessage): void {
    let legacyThinkingUpdate: WsServerMessage | undefined;
    let encoded: string | undefined;
    for (const conn of this.clients) {
      if (conn.ws.readyState !== WebSocket.OPEN) continue;
      if (
        msg.type !== "service_stopping"
        && msg.type !== "pong"
        && msg.type !== "task_finished"
        && msg.type !== "session_status"
        && msg.type !== "sessions_changed"
        && msg.type !== "config_updated"
        && msg.type !== "session_ui_state_updated"
        && msg.type !== "git_status_updated"
        && msg.type !== "worktree_updated"
        && msg.type !== "task_board_updated"
        && msg.type !== "automations_updated"
        && msg.sessionKey !== conn.sessionKey
      ) {
        continue;
      }

      // Backpressure guard: slow browser cannot stall Pi stdout consumption or cause unbounded server buffering.
      if (conn.ws.bufferedAmount > HIGH_WATER_BYTES) {
        conn.needsResync = true;
        continue;
      }

      if (conn.needsResync && msg.type !== "service_stopping") {
        this.resync(conn);
        continue;
      }

      if (msg.type === "thinking_delta" && !conn.thinkingDeltas) {
        if (!legacyThinkingUpdate) {
          legacyThinkingUpdate = this.runtimes.getRuntime(msg.sessionKey)?.getTurnUpdate(msg.turnId, msg.seq);
          if (!legacyThinkingUpdate) continue;
        }
        this.sendRaw(conn, legacyThinkingUpdate);
      } else {
        // Serialize a broadcast only once even when several tabs observe the same session.
        try { conn.ws.send(encoded ??= JSON.stringify(msg)); } catch { /* Closed during broadcast. */ }
      }
    }
  }

  private resync(conn: ClientConn): void {
    conn.needsResync = false;
    if (conn.sessionKey === "__global__") {
      this.sendRaw(conn, { type: "sessions_changed" });
      return;
    }
    const runtime = this.runtimes.getRuntime(conn.sessionKey);
    if (!runtime) {
      this.sendRaw(conn, { type: "session_closed", sessionKey: conn.sessionKey });
      return;
    }
    this.sendRaw(conn, { type: "snapshot", sessionKey: conn.sessionKey, snapshot: runtime.getSnapshot() });
    this.sendRaw(conn, { type: "sessions_changed" });
  }

  private sendRaw(conn: ClientConn, msg: WsServerMessage): void {
    if (conn.ws.readyState !== WebSocket.OPEN) return;
    try {
      conn.ws.send(JSON.stringify(msg));
    } catch {
      // ignore closed socket race
    }
  }

  private handleTerminalUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, url: URL): void {
    const terminalId = url.searchParams.get("terminalId") || "";
    const term = this.terminals?.getTerminal(terminalId);
    if (!term || !this.terminals) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const mgr = this.terminals;

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.terminalClients.add(ws);
      const sendTerm = (msg: WsTerminalServerMessage) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        try {
          ws.send(JSON.stringify(msg));
        } catch {
          // ignore
        }
      };

      const initInfo = mgr.listTerminals().find((t) => t.terminalId === terminalId) || {
        terminalId: term.terminalId,
        projectId: term.projectId,
        cwd: term.cwd,
        title: term.title,
        kind: term.kind,
        sessionKey: term.sessionKey,
        cols: term.cols,
        rows: term.rows,
        running: term.running,
        exitCode: term.exitCode,
        createdAt: term.createdAt
      };
      sendTerm({
        type: "terminal_init",
        terminal: initInfo,
        replayBase64: mgr.getReplayBase64(terminalId)
      });

      let dropped = false;
      const reportGap = () => {
        if (!dropped) return;
        sendTerm({ type: "terminal_gap", terminalId });
        dropped = false;
      };
      const onData = (dataBase64: string) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        if (ws.bufferedAmount > HIGH_WATER_BYTES) {
          dropped = true;
          return;
        }
        reportGap();
        sendTerm({ type: "terminal_data", terminalId, dataBase64 });
      };
      const onExit = (exitCode: number | null) => {
        reportGap();
        sendTerm({ type: "terminal_exit", terminalId, exitCode });
      };

      term.events.on("data", onData);
      term.events.on("exit", onExit);

      ws.on("message", (raw) => {
        try {
          const parsed = JSON.parse(raw.toString("utf8")) as Record<string, unknown>;
          if (parsed.type === "ping") {
            if (ws.bufferedAmount <= HIGH_WATER_BYTES) reportGap();
            sendTerm({ type: "pong" });
          } else if (parsed.type === "input" && typeof parsed.dataBase64 === "string") {
            mgr.writeInput(terminalId, parsed.dataBase64);
          } else if (
            parsed.type === "resize" &&
            typeof parsed.cols === "number" &&
            typeof parsed.rows === "number"
          ) {
            mgr.resize(terminalId, parsed.cols, parsed.rows);
          }
        } catch {
          // Ignore malformed terminal WS frame
        }
      });

      const cleanup = () => {
        this.terminalClients.delete(ws);
        term.events.off("data", onData);
        term.events.off("exit", onExit);
      };
      ws.on("close", cleanup);
      ws.on("error", cleanup);
    });
  }

  closeAll(): void {
    this.unsubBroadcast();
    for (const conn of Array.from(this.clients)) {
      conn.release?.();
      try {
        conn.ws.close(1001, "Service stopping");
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    for (const ws of this.terminalClients) {
      try {
        ws.close(1001, "Service stopping");
      } catch {
        // ignore
      }
    }
    this.terminalClients.clear();
    this.wss.close();
  }
}
