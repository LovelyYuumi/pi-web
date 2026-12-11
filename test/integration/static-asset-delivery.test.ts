import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";

const fakePi = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));

function request(url: string, encoding: string, method = "GET") {
  return new Promise<{ status?: number; headers: http.IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
    const req = http.request(url, { method, headers: { "Accept-Encoding": encoding } }, res => {
      const chunks: Buffer[] = [];
      res.on("data", chunk => chunks.push(chunk));
      res.on("error", reject);
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.setTimeout(3_000, () => req.destroy(new Error("Static asset request timed out")));
    req.on("error", reject);
    req.end();
  });
}

it("negotiates cached gzip and identity representations and refreshes mutable assets", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "piw-static-delivery-"));
  const webDistDir = path.join(root, "web");
  const assets = path.join(webDistDir, "assets");
  const agentDir = path.join(root, "agent");
  const data = Buffer.from("console.log('asset delivery fixture');\n".repeat(256));
  let server: Awaited<ReturnType<typeof startPiWebServer>> | undefined;
  try {
    fs.mkdirSync(assets, { recursive: true });
    fs.mkdirSync(agentDir);
    fs.writeFileSync(path.join(assets, "main-A12b34cD.js"), data);
    const index = path.join(webDistDir, "index.html");
    fs.writeFileSync(index, data);
    server = await startPiWebServer({
      preferredPort: 0, strictPort: true, offline: true, piBin: fakePi,
      agentDirOverride: agentDir, webDistDir, writeStateFiles: false, idleTimeoutMs: 0
    });
    const assetUrl = `${server.url}/assets/main-A12b34cD.js`;
    const compressed = await request(assetUrl, "br, gzip;q=0.5");
    expect(compressed.status).toBe(200);
    expect(compressed.headers).toMatchObject({
      "cache-control": "public, max-age=31536000, immutable", "content-encoding": "gzip",
      "content-length": String(compressed.body.length), vary: "Accept-Encoding"
    });
    expect(compressed.body.length).toBeLessThan(data.length);
    expect(gunzipSync(compressed.body)).toEqual(data);

    const identity = await request(assetUrl, "gzip;q=0, *;q=1");
    expect(identity.status).toBe(200);
    expect(identity.headers).toMatchObject({ "content-length": String(data.length), vary: "Accept-Encoding" });
    expect(identity.headers["content-encoding"]).toBeUndefined();
    expect(identity.body).toEqual(data);

    const head = await request(assetUrl, "gzip", "HEAD");
    expect(head.status).toBe(200);
    expect(head.headers["content-length"]).toBe(String(compressed.body.length));
    expect(head.body).toHaveLength(0);

    const before = await request(server.url, "gzip");
    expect(before.headers["cache-control"]).toBe("no-store");
    expect(gunzipSync(before.body)).toEqual(data);
    const updated = Buffer.concat([data, Buffer.from("updated content")]);
    fs.writeFileSync(index, updated);
    const after = await request(server.url, "gzip");
    expect(gunzipSync(after.body)).toEqual(updated);
  } finally {
    await server?.stop();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 50 });
  }
});
