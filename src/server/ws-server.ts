import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type { WsServerMessage } from "../shared/types.js";
import { parseCookieHeader, type AuthManager } from "./auth.js";
import type { RuntimeManager } from "./runtime-manager.js";

const HIGH_WATER_BYTES = 1024 * 1024; // 1 MB per browser socket

interface ClientConn {
  ws: WebSocket;
  sessionKey: string;
  needsResync: boolean;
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
  private unsubBroadcast: () => void;
  private auth: AuthManager;
  private runtimes: RuntimeManager;
  private getPort: () => number;

  constructor(auth: AuthManager, runtimes: RuntimeManager, getPort: () => number) {
    this.auth = auth;
    this.runtimes = runtimes;
    this.getPort = getPort;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: 512 * 1024 });

    this.unsubBroadcast = this.runtimes.onBroadcast((msg) => {
      this.broadcast(msg);
    });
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
    if (url.pathname !== "/ws") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const sessionKey = url.searchParams.get("sessionKey") || "";
    const runtime = this.runtimes.getRuntime(sessionKey);
    if (!runtime) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const conn: ClientConn = { ws, sessionKey, needsResync: false };
      this.clients.add(conn);

      void runtime
        .ensureStarted()
        .catch(() => {
          // Even if crashed, still deliver current snapshot so UI shows interrupted/crash state
        })
        .finally(() => {
          if (ws.readyState === WebSocket.OPEN) {
            this.sendRaw(conn, {
              type: "snapshot",
              sessionKey,
              snapshot: runtime.getSnapshot()
            });
          }
        });

      ws.on("message", (data) => {
        try {
          const parsed = JSON.parse(data.toString("utf8")) as Record<string, unknown>;
          if (parsed.type === "ping") {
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

      ws.on("close", () => {
        this.clients.delete(conn);
      });

      ws.on("error", () => {
        this.clients.delete(conn);
      });
    });
  }

  private broadcast(msg: WsServerMessage): void {
    for (const conn of this.clients) {
      if (conn.ws.readyState !== WebSocket.OPEN) continue;
      if (msg.type !== "service_stopping" && msg.type !== "pong" && msg.sessionKey !== conn.sessionKey) {
        continue;
      }

      // Backpressure guard: slow browser cannot stall Pi stdout consumption or cause unbounded server buffering.
      if (conn.ws.bufferedAmount > HIGH_WATER_BYTES) {
        conn.needsResync = true;
        continue;
      }

      if (conn.needsResync && msg.type !== "service_stopping") {
        conn.needsResync = false;
        const rt = this.runtimes.getRuntime(conn.sessionKey);
        if (rt) {
          this.sendRaw(conn, {
            type: "snapshot",
            sessionKey: conn.sessionKey,
            snapshot: rt.getSnapshot()
          });
        }
        continue;
      }

      this.sendRaw(conn, msg);
    }
  }

  private sendRaw(conn: ClientConn, msg: WsServerMessage): void {
    if (conn.ws.readyState !== WebSocket.OPEN) return;
    try {
      conn.ws.send(JSON.stringify(msg));
    } catch {
      // ignore closed socket race
    }
  }

  closeAll(): void {
    this.unsubBroadcast();
    for (const conn of this.clients) {
      try {
        conn.ws.close(1001, "Service stopping");
      } catch {
        // ignore
      }
    }
    this.clients.clear();
    this.wss.close();
  }
}
