import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import WebSocket from "ws";
import { afterEach, describe, expect, it } from "vitest";
import { startPiWebServer } from "../../src/daemon.js";
import type { SessionSnapshot, WorkspaceFilePreview, WsServerMessage } from "../../src/shared/types.js";

const FAKE_PI = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2Z0AAAAASUVORK5CYII=";
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function authClient(baseUrl: string, handoffCode: string) {
  const res = await fetch(`${baseUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ code: handoffCode })
  });
  const cookie = res.headers.get("set-cookie")!.split(";")[0]!;
  const body = (await res.json()) as { csrfToken: string };
  return {
    cookie,
    headers: {
      "Content-Type": "application/json",
      Origin: baseUrl,
      Cookie: cookie,
      "x-pi-web-csrf": body.csrfToken
    }
  };
}

async function waitFor(fn: () => boolean, label: string, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fn()) return;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Timed out waiting for: ${label}`);
}

describe("/grill-me flow, mid-stream model switching & sandboxed HTML preview", () => {
  it("handles /grill-me with and without images, allows model & thinking changes mid-stream, and serves sandboxed HTML previews", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-grill-preview-"));
    const proj = path.join(tmp, "proj");
    const agentDir = path.join(tmp, "agent");
    const sessionDir = path.join(tmp, "sessions");
    fs.mkdirSync(path.join(proj, "demo"), { recursive: true });
    fs.mkdirSync(agentDir, { recursive: true });
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(proj, "demo", "index.html"),
      "<!doctype html><html><head><link rel=\"stylesheet\" href=\"./style.css\"></head><body><h1>Preview Works</h1></body></html>",
      "utf8"
    );
    fs.writeFileSync(path.join(proj, "demo", "style.css"), "body { color: #0f172a; }", "utf8");
    fs.writeFileSync(path.join(proj, "demo", "content.json"), '{"title":"public fixture"}', "utf8");
    const protectedAssets = [".env", ".env.local", "mcp.json", "models.json", "fixture.key"];
    for (const name of protectedAssets) fs.writeFileSync(path.join(proj, "demo", name), "fixture content");
    fs.symlinkSync("models.json", path.join(proj, "demo", "model-alias.json"));
    fs.writeFileSync(path.join(proj, "auth.json"), "{\"token\":\"secret\"}", "utf8");
    fs.writeFileSync(path.join(tmp, "outside.txt"), "top-secret", "utf8");
    fs.symlinkSync(path.join(tmp, "outside.txt"), path.join(proj, "demo", "escape.html"));

    const server = await startPiWebServer({
      preferredPort: 0,
      strictPort: true,
      piBin: FAKE_PI,
      agentDirOverride: agentDir,
      sessionDirOverride: sessionDir,
      writeStateFiles: false,
      idleTimeoutMs: 0
    });
    cleanups.push(async () => {
      await server.stop();
      fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    });

    const p = server.runtimes.registerProject(proj);
    const folderId = p.folders[0]!.folderId;
    const client = await authClient(server.url, server.auth.mintHandoff(p.projectId).handoffCode);
    const openRes = await fetch(`${server.url}/api/projects/${p.projectId}/open`, {
      method: "POST",
      headers: client.headers,
      body: "{}"
    });
    const { snapshot } = (await openRes.json()) as { snapshot: SessionSnapshot };

    const msgs: WsServerMessage[] = [];
    const ws = new WebSocket(`ws://127.0.0.1:${server.port}/ws?sessionKey=${encodeURIComponent(snapshot.sessionKey)}`, {
      headers: { Origin: server.url, Cookie: client.cookie }
    });
    ws.on("message", (d) => msgs.push(JSON.parse(d.toString())));
    await new Promise<void>((r) => ws.on("open", () => r()));
    cleanups.push(() => ws.close());

    // 1a. /grill-me without images completes cleanly without duplicate fake handled command turn
    const grillRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "/grill-me 设计插件系统" })
    });
    expect(grillRes.status).toBe(200);

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            m.turn.userMessage.text === "/grill-me 设计插件系统"
        ),
      "/grill-me turn completed"
    );

    const grillSnap = await (
      await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/snapshot`, {
        headers: client.headers
      })
    ).json();
    expect(grillSnap.snapshot.turns).toHaveLength(1);
    expect(grillSnap.snapshot.turns[0].userMessage.text).toBe("/grill-me 设计插件系统");

    // 1b. /grill-me WITH image uses [grill-me] prefix cleanly on wire and normalizes display text
    msgs.length = 0;
    const grillImgRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({
        message: "/grill-me 看图设计",
        images: [{ type: "image", data: TINY_PNG_BASE64, mimeType: "image/png" }]
      })
    });
    expect(grillImgRes.status).toBe(200);

    await waitFor(
      () =>
        msgs.some(
          (m) =>
            m.type === "turn_upsert" &&
            m.turn.status === "completed" &&
            m.turn.userMessage.text === "/grill-me 看图设计"
        ),
      "/grill-me image turn completed"
    );

    const grillImgSnap = await (
      await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/snapshot`, {
        headers: client.headers
      })
    ).json();
    expect(grillImgSnap.snapshot.turns[1].userMessage.text).toBe("/grill-me 看图设计");
    expect(grillImgSnap.snapshot.turns[1].userMessage.images).toHaveLength(1);

    // 2. Model & thinking switch during active streaming does not fail or clobber isStreaming
    msgs.length = 0;
    await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/prompt`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ message: "Slow streaming [SLOW]" })
    });

    await waitFor(
      () => msgs.some((m) => m.type === "turn_delta" && m.delta.includes("分段1")),
      "slow stream started"
    );

    const modelRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/model`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ provider: "fake-openai", modelId: "fake-fast" })
    });
    expect(modelRes.status).toBe(200);
    const modelBody = (await modelRes.json()) as { model: { provider: string; id: string } };
    expect(modelBody.model.id).toBe("fake-fast");

    const thinkingRes = await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/thinking`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ level: "off" })
    });
    expect(thinkingRes.status).toBe(200);

    // Confirm streaming stayed alive right after switching
    const midSnap = (await (
      await fetch(`${server.url}/api/sessions/${encodeURIComponent(snapshot.sessionKey)}/snapshot`, {
        headers: client.headers
      })
    ).json()) as { snapshot: SessionSnapshot };
    expect(midSnap.snapshot.isStreaming).toBe(true);
    expect(midSnap.snapshot.model?.id).toBe("fake-fast");

    await waitFor(
      () => msgs.some((m) => m.type === "state_patch" && m.patch.isStreaming === false),
      "slow stream settled"
    );

    // 3. File preview kind === "html" + sandboxed /preview/:token/ delivery & strict confinement
    const fileRes = await fetch(
      `${server.url}/api/projects/${p.projectId}/file?folderId=${encodeURIComponent(folderId)}&relPath=${encodeURIComponent("demo/index.html")}`,
      { headers: client.headers }
    );
    expect(fileRes.status).toBe(200);
    const filePreview = (await fileRes.json()) as WorkspaceFilePreview;
    expect(filePreview.kind).toBe("html");
    expect(filePreview.content).toContain("Preview Works");

    const sessionRes = await fetch(`${server.url}/api/projects/${p.projectId}/preview-session`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ folderId, relPath: "demo/index.html" })
    });
    expect(sessionRes.status).toBe(200);
    const { url: previewPath } = (await sessionRes.json()) as { url: string };
    expect(previewPath).toMatch(/^\/preview\/[a-f0-9]{64}\/demo\/index\.html$/);

    const htmlRes = await fetch(`${server.url}${previewPath}`);
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("content-type")).toContain("text/html");
    const csp = htmlRes.headers.get("content-security-policy") || "";
    expect(csp).toContain("sandbox");
    expect(csp).toContain("frame-ancestors 'self'");
    expect(csp).not.toContain("allow-same-origin");
    expect(htmlRes.headers.get("x-frame-options")).toBe("SAMEORIGIN");
    expect(htmlRes.headers.get("referrer-policy")).toBe("no-referrer");
    expect(await htmlRes.text()).toContain("Preview Works");

    // Sibling CSS resolves under the same token
    const token = previewPath.split("/")[2]!;
    const cssRes = await fetch(`${server.url}/preview/${token}/demo/style.css`);
    expect(cssRes.status).toBe(200);
    expect(cssRes.headers.get("content-type")).toContain("text/css");
    expect(await cssRes.text()).toContain("#0f172a");

    const externalSession = await fetch(`${server.url}/api/external-preview-session`, {
      method: "POST",
      headers: client.headers,
      body: JSON.stringify({ path: path.join(proj, "demo", "index.html") })
    });
    expect(externalSession.status).toBe(200);
    const externalPreview = (await externalSession.json()) as { url: string };
    for (const document of [previewPath, externalPreview.url]) {
      const base = new URL(document, server.url);
      expect(await (await fetch(new URL("content.json", base))).json()).toEqual({ title: "public fixture" });
      for (const name of [...protectedAssets, "model-alias.json"]) {
        for (const method of ["GET", "HEAD"]) {
          const result = await fetch(new URL(name, base), { method });
          expect(result.status, `${method} ${name}`).toBe(403);
        }
      }
    }

    // Secret files, encoded traversal & symlink escapes are blocked (403); invalid tokens are 404
    const secretRes = await fetch(`${server.url}/preview/${token}/auth.json`);
    expect(secretRes.status).toBe(403);
    const traversalRes = await fetch(`${server.url}/preview/${token}/demo%2f..%2f..%2foutside.txt`);
    expect(traversalRes.status).toBe(403);
    const symlinkRes = await fetch(`${server.url}/preview/${token}/demo/escape.html`);
    expect(symlinkRes.status).toBe(403);
    const invalidTokenRes = await fetch(`${server.url}/preview/${"0".repeat(64)}/demo/index.html`);
    expect(invalidTokenRes.status).toBe(404);
  });
});

it("serves raster images relative to the Markdown file in its authorized folder only", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-markdown-preview-"));
  cleanups.push(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const primary = path.join(tmp, "primary");
  const secondary = path.join(tmp, "secondary");
  const agentDir = path.join(tmp, "agent");
  const sessionDir = path.join(tmp, "sessions");
  const docs = "docs/README.md";
  const imageName = "界面 截图.PNG";
  const png = Buffer.from(TINY_PNG_BASE64, "base64");
  for (const folder of [primary, secondary]) {
    fs.mkdirSync(path.join(folder, "docs"), { recursive: true });
    fs.mkdirSync(path.join(folder, "images"));
    fs.writeFileSync(path.join(folder, docs), `![Screenshot](<../images/${imageName}>)`);
  }
  fs.mkdirSync(agentDir);
  fs.mkdirSync(sessionDir);
  fs.writeFileSync(path.join(secondary, "images", imageName), png);
  const readmeScreenshot = "docs/images/pi-studio-workbench.jpg";
  const jpeg = fs.readFileSync(new URL(`../../${readmeScreenshot}`, import.meta.url));
  fs.mkdirSync(path.join(secondary, "docs", "images"));
  fs.writeFileSync(path.join(secondary, readmeScreenshot), jpeg);
  fs.writeFileSync(path.join(secondary, "README.md"), `![Workbench screenshot](${readmeScreenshot})`);
  const oversized = path.join(secondary, "images", "oversized.png");
  fs.writeFileSync(oversized, png);
  fs.truncateSync(oversized, 4 * 1024 * 1024 + 1);
  fs.writeFileSync(path.join(secondary, "images", "disguised.png"), "<svg></svg>");
  fs.writeFileSync(path.join(secondary, "images", "graphic.svg"), "<svg></svg>");
  fs.writeFileSync(path.join(secondary, "models.json"), '{"apiKey":"private"}');
  fs.writeFileSync(path.join(secondary, "docs", "plain.txt"), "not Markdown");
  fs.writeFileSync(path.join(tmp, "outside.png"), png);
  fs.symlinkSync(path.join(tmp, "outside.png"), path.join(secondary, "images", "escape.png"));
  fs.symlinkSync(path.join(secondary, "models.json"), path.join(secondary, "images", "secret.png"));

  const server = await startPiWebServer({
    preferredPort: 0,
    strictPort: true,
    piBin: FAKE_PI,
    agentDirOverride: agentDir,
    sessionDirOverride: sessionDir,
    writeStateFiles: false,
    idleTimeoutMs: 0
  });
  cleanups.push(() => server.stop());
  const project = server.runtimes.registerProject(primary);
  const added = server.runtimes.addFolderToProject(project.projectId, secondary);
  const folderId = added.folders.find((folder) => folder.folderId !== project.defaultFolderId)!.folderId;
  const client = await authClient(server.url, server.auth.mintHandoff(project.projectId).handoffCode);
  const href = `../images/${encodeURIComponent(imageName)}`;
  const url = (imageHref = href, relPath = docs, id = folderId) =>
    `${server.url}/api/projects/${project.projectId}/markdown-image?${new URLSearchParams({ folderId: id, relPath, href: imageHref })}`;
  const get = (imageHref?: string, relPath?: string, id?: string) => fetch(url(imageHref, relPath, id), { headers: client.headers });

  expect((await fetch(url())).status).toBe(401);
  expect((await fetch(url(), { headers: { ...client.headers, Origin: "https://example.com" } })).status).toBe(403);
  expect((await fetch(url(), { headers: { Cookie: client.cookie, "Sec-Fetch-Site": "same-site" } })).status).toBe(403);
  const image = await fetch(url(), { headers: { Cookie: client.cookie, "Sec-Fetch-Site": "same-origin" } });
  expect(image.status).toBe(200);
  expect(image.headers.get("content-type")).toBe("image/png");
  expect(image.headers.get("x-content-type-options")).toBe("nosniff");
  expect(image.headers.get("cache-control")).toBe("no-store");
  expect(image.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(Buffer.from(await image.arrayBuffer())).toEqual(png);
  const readmeImage = await get(readmeScreenshot, "README.md");
  expect(readmeImage.status).toBe(200);
  expect(readmeImage.headers.get("content-type")).toBe("image/jpeg");
  expect(Buffer.from(await readmeImage.arrayBuffer())).toEqual(jpeg);
  expect((await get(href, docs, project.defaultFolderId)).status).toBe(404);
  expect((await get(href, docs, "")).status).toBe(400);
  expect((await get(href, "docs/plain.txt")).status).toBe(404);
  expect((await get(href, path.join(secondary, docs))).status).toBe(400);
  expect((await get("../images/missing.png")).status).toBe(404);
  expect((await get("../images/disguised.png")).status).toBe(404);
  expect((await get("../images/oversized.png")).status).toBe(404);
  for (const unsafe of [
    "../images/graphic.svg", "https://example.com/a.png", "//example.com/a.png", "data:image/png,123",
    "/outside.png", "C:/outside.png", "%2foutside.png", "%5coutside.png", "bad%00name.png"
  ]) {
    expect((await get(unsafe)).status, unsafe).toBe(400);
  }
  for (const unsafe of ["../../outside.png", "%2e%2e/%2e%2e/outside.png", "../images/escape.png", "../images/secret.png"]) {
    const response = await get(unsafe);
    expect(response.status, unsafe).toBe(403);
    expect(await response.text()).not.toContain(tmp);
  }

  fs.renameSync(secondary, `${secondary}-moved`);
  fs.symlinkSync(`${secondary}-moved`, secondary, "dir");
  expect((await get()).status).toBe(403);
});

it("imports only confirmed temporary raster references, survives a cold resume and purges the session copy", async () => {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-image-link-")));
  const cwd = path.join(tmp, "project");
  const stateDir = path.join(tmp, "state");
  const image = path.join(tmp, "screen #1.png");
  const fake = path.join(tmp, "wrong.png");
  const alias = path.join(tmp, "alias.png");
  const png = Buffer.from(TINY_PNG_BASE64, "base64");
  fs.mkdirSync(cwd);
  fs.writeFileSync(image, png);
  fs.writeFileSync(fake, "<html>not a PNG</html>");
  if (process.platform !== "win32") fs.symlinkSync(image, alias);
  const options = { stateDir, agentDirOverride: path.join(tmp, "agent"), piBin: FAKE_PI,
    preferredPort: 0, strictPort: true, idleTimeoutMs: 0, offline: true };
  let server = await startPiWebServer(options);
  cleanups.push(async () => {
    await server.stop();
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  });
  const { projectId, defaultFolderId } = server.runtimes.registerProject(cwd);
  const runtime = await server.runtimes.createDraftSession(projectId);
  const source = image.replaceAll("\\", "/");
  const wrong = fake.replaceAll("\\", "/");
  await runtime.sendPrompt({ message: [
    "[查看天管理](" + pathToFileURL(image).href + ")",
    "![bad](" + pathToFileURL(fake).href + ")",
    "![link](" + pathToFileURL(alias).href + ")"
  ].join("\n\n") });
  await waitFor(() => !runtime.isBusy && !!runtime.currentSessionFile && runtime.getSnapshot().turns[0]?.status === "completed", "image reply");
  const sessionId = runtime.currentSessionId;
  const name = path.basename(runtime.currentSessionFile!);
  let client = await authClient(server.url,server.auth.mintHandoff(projectId).handoffCode);
  const url = (key: string, turn: string, src: string) =>
    server.url + "/api/sessions/" + encodeURIComponent(key) + "/temporary-image/" + turn + "?path=" + encodeURIComponent(src);
  const first = (src: string) => url(runtime.sessionKey, runtime.getSnapshot().turns[0]!.id, src);
  const post = (src: string) => fetch(first(src), {method:"POST", headers:client.headers});
  expect((await fetch(first(source))).status).toBe(401);
  expect((await fetch(first(source), { method:"POST",headers:{Cookie:client.cookie, Origin:server.url} })).status).toBe(403);
  expect((await fetch(first(source), {headers:client.headers})).status).toBe(204);
  expect((await post(wrong)).status).toBe(422);
  if (process.platform !== "win32") expect((await post(alias)).status).toBe(422);
  expect((await post(source.replace("screen", "unreferenced"))).status).toBe(403);
  const workspace = server.url + "/api/sessions/" + encodeURIComponent(runtime.sessionKey) + "/workspace-image?";
  const workspaceGet = (folderId: string, file: string) =>
    fetch(workspace + new URLSearchParams({ folderId, path: file }), { headers: client.headers });
  expect((await workspaceGet("unknown", "screen.png")).status).toBe(403);
  expect((await workspaceGet(defaultFolderId, "../screen.png")).status).toBe(400);
  expect((await workspaceGet(defaultFolderId, source)).status).toBe(400);
  expect((await post(source)).status).toBe(200);
  fs.unlinkSync(image);
  await server.stop();
  server = await startPiWebServer(options);
  client = await authClient(server.url,server.auth.mintHandoff(projectId).handoffCode);
  const resumed = await server.runtimes.resumeSession(projectId, sessionId);
  const saved = url(resumed.sessionKey, resumed.getSnapshot().turns[0]!.id, source);
  expect((await fetch(saved, {headers:{Cookie:client.cookie, "Sec-Fetch-Site":"cross-site"}})).status).toBe(403);
  const response = await fetch(saved, {headers:client.headers});
  expect(response.status).toBe(200);
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  await server.runtimes.manageSession(projectId, defaultFolderId, sessionId, "active", "delete", name);
  expect(fs.readdirSync(path.join(stateDir,"chat-images"))).toEqual([]);
});
