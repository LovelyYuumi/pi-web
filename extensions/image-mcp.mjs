import { randomBytes, timingSafeEqual } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

const versions = ["2025-11-25", "2025-06-18", "2025-03-26"];
const bodyLimit = 32 * 1024;

export async function startImageMcp(tool, generate, signal) {
  return startLocalToolMcp("pi_studio_images", [tool], async (_name, args, requestSignal) => {
    if (typeof args.prompt !== "string" || !args.prompt.trim() || args.prompt.length > 4000) throw new Error("Invalid image tool arguments.");
    return generate(args.prompt.trim(), requestSignal);
  }, signal);
}

export async function startLocalToolMcp(name, tools, execute, signal) {
  signal.throwIfAborted();
  const token = `Bearer ${randomBytes(32).toString("base64url")}`;
  const expected = Buffer.from(token);
  let authority;
  let generating = false;

  const server = createServer({ requestTimeout: 10_000, headersTimeout: 5_000 }, (request, response) => {
    void dispatch(request, response).catch(() => {
      if (!response.headersSent && !response.destroyed) response.writeHead(400).end();
    });
  });
  function close() {
    server.close();
    server.closeAllConnections();
  }

  async function dispatch(request, response) {
    // The ACP peer receives the short-lived key through session/new. Browsers
    // have no access to it and cannot access the endpoint through another host.
    const supplied = Buffer.from(request.headers.authorization ?? "");
    if (request.headers.host !== authority || request.headers.origin !== undefined
      || supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
      response.writeHead(403).end();
      return;
    }
    if (request.url !== "/mcp") {
      response.writeHead(404).end();
      return;
    }
    if (request.method !== "POST") {
      response.writeHead(405, { Allow: "POST" }).end();
      return;
    }

    const body = [];
    let size = 0;
    for await (const chunk of request) {
      size += chunk.length;
      if (size > bodyLimit) {
        response.writeHead(413).end();
        return;
      }
      body.push(chunk);
    }
    const message = JSON.parse(Buffer.concat(body).toString("utf8"));
    if (message?.jsonrpc !== "2.0" || typeof message.method !== "string") {
      response.writeHead(400).end();
      return;
    }
    if (message.id === undefined) {
      response.writeHead(202).end();
      return;
    }
    if (typeof message.id !== "string" && typeof message.id !== "number") {
      response.writeHead(400).end();
      return;
    }

    const reply = (payload) => {
      if (response.destroyed) return;
      response.writeHead(200, { "Content-Type": "application/json", "Cache-Control": "no-store" });
      response.end(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...payload }));
    };
    const result = (value) => reply({ result: value });
    const error = (code, message) => reply({ error: { code, message } });
    switch (message.method) {
      case "initialize": {
        const requested = message.params?.protocolVersion;
        result({
          protocolVersion: versions.includes(requested) ? requested : versions[0],
          serverInfo: { name, version: "1" },
          capabilities: { tools: {} }
        });
        return;
      }
      case "ping":
        result({});
        return;
      case "tools/list":
        result({ tools });
        return;
      case "tools/call": {
        const args = message.params?.arguments ?? {};
        if (!tools.some(tool => tool.name === message.params?.name) || typeof args !== "object" || Array.isArray(args) || args === null) {
          error(-32602, "Invalid tool arguments.");
          return;
        }
        if (generating) {
          result({ isError: true, content: [{ type: "text", text: "Wait for the current operation to finish." }] });
          return;
        }
        const requestController = new AbortController();
        response.once("close", () => requestController.abort());
        generating = true;
        try {
          result(await execute(message.params.name, args, AbortSignal.any([signal, requestController.signal])));
        } catch (cause) {
          result({ isError: true, content: [{ type: "text", text: cause instanceof Error ? cause.message : "Tool request failed." }] });
        } finally {
          generating = false;
        }
        return;
      }
      default:
        error(-32601, "Method not found");
    }
  }

  try {
    // Add the listener before binding so a stopped turn cancels startup too.
    const listening = once(server, "listening", { signal });
    server.listen(0, "127.0.0.1");
    await listening;
    authority = `127.0.0.1:${server.address().port}`;
  } catch (error) {
    close();
    throw error;
  }
  signal.addEventListener("abort", close, { once: true });
  server.unref();
  return { type: "http", name, url: `http://${authority}/mcp`, headers: [{ name: "Authorization", value: token }] };
}
