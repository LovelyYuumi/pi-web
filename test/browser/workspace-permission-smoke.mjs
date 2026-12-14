// Run after `npm run build`: node --test test/browser/workspace-permission-smoke.mjs
import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { startPiWebServer } from "../../dist/daemon.js";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
// Unlike fake-pi.mjs, this fixture executes the real permission guard's slash command.
const piBin = fileURLToPath(new URL("../fixtures/fake-permission-default-pi.mjs", import.meta.url));
const timeout = 15_000;
const permissionStatusKey = "pi-studio-permission";

test("zero-turn workspace permission toolbar matches its success toast when WS updates are lost", async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "pi-web-permission-smoke-")));
  let browser;
  let daemon;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      await daemon?.stop();
      await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
  delete process.env.PI_STUDIO_FORCE_READ_ONLY;
  delete process.env.TEST_PI_PERMISSION_PROVIDER;
  const cwd = path.join(root, "workspace-permission");
  await mkdir(cwd);
  daemon = await startPiWebServer({
    preferredPort: 0, strictPort: true, offline: true, writeStateFiles: false,
    agentDirOverride: path.join(root, "agent"), sessionDirOverride: path.join(root, "sessions"), piBin
  });
  const { url: origin, auth, runtimes } = daemon;
  const { projectId } = runtimes.registerProject(cwd);
  const { handoffCode } = auth.mintHandoff(projectId);

  const executablePath = process.env.PI_STUDIO_SMOKE_CHROME;
  const useBundledChromium = process.env.CI || existsSync(chromium.executablePath());
  browser = await chromium.launch(executablePath ? { executablePath }
    : { channel: useBundledChromium ? "chromium" : "chrome" });
  const context = await browser.newContext({ locale: "zh-CN", serviceWorkers: "block", viewport: { width: 1720, height: 1000 } });
  context.setDefaultTimeout(timeout);
  await context.addInitScript(() => {
    localStorage.setItem("pi-studio:welcome-guide:v1", JSON.stringify({ completed: true, activeStep: 7, steps: {} }));
  });
  await context.route(/^https?:\/\//, route => {
    return new URL(route.request().url()).origin === origin ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  const pageErrors = [];
  const promptPosts = [];
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("request", request => {
    if (request.method() === "POST" && /^\/api\/sessions\/[^/]+\/prompt$/.test(new URL(request.url()).pathname)) {
      promptPosts.push(request.url());
    }
  });
  const wsEvents = new EventEmitter();
  const waitForFrame = name => once(wsEvents, name, { signal: AbortSignal.timeout(timeout) }).catch(cause => {
    throw new Error(`Timed out waiting for workspace WebSocket frame: ${name}`, { cause });
  });
  const wsHost = new URL(origin).host;
  let suppressPermission = false;
  let sessionConnections = 0;
  await page.routeWebSocket(url => url.host === wsHost && url.pathname === "/ws" &&
    (url.searchParams.get("sessionKey") ?? "").startsWith(`${projectId}:`), socket => {
    sessionConnections++;
    const server = socket.connectToServer();
    server.onMessage(raw => {
      const frame = JSON.parse(raw.toString());
      // Keep the real socket open and forward all unrelated traffic. Suppress both
      // permission projections and any snapshot that could convey the new mode.
      if (suppressPermission && (
        frame.type === "snapshot" ||
        (frame.type === "extension_ui" && frame.payload?.statusKey === permissionStatusKey) ||
        (frame.type === "state_patch" && frame.patch?.permission)
      )) {
        if (frame.patch?.permission?.baseMode === "standard") wsEvents.emit("dropped-standard");
        return;
      }
      socket.send(raw);
      if (frame.type === "snapshot") wsEvents.emit("initial-snapshot", frame.snapshot);
    });
  });

  const [[initial]] = await Promise.all([waitForFrame("initial-snapshot"), page.goto(`${origin}/#code=${handoffCode}`)]);
  const runtime = runtimes.getRuntime(initial.sessionKey);
  assert.ok(runtime?.isUnusedDraft, "The actual workspace runtime must be an unused draft");
  assert.equal(initial.projectId, projectId);
  assert.equal(initial.permission.baseMode, "ask-risky");
  assert.deepEqual(initial.turns, []);

  const toolbar = page.locator(".composer-toolbar");
  const askSensitive = toolbar.getByRole("button", { name: "敏感确认", exact: true });
  const fullAccess = toolbar.getByRole("button", { name: "完全放行", exact: true });
  const composer = page.getByRole("textbox", { name: "消息内容", exact: true });
  const draftText = "Unsent permission regression draft";
  try {
    await composer.fill(draftText);
  } catch (cause) {
    const dom = (await page.locator("body").ariaSnapshot()).slice(0, 3500);
    throw new Error(`No draft composer; browser errors: ${pageErrors.join("; ")}\n${dom}`, { cause });
  }
  const timeOrigin = await page.evaluate(() => performance.timeOrigin);
  const sessionUrl = page.url();
  await askSensitive.click();
  const permissions = page.getByRole("dialog", { name: "本地权限模式", exact: true });
  const permissionUrl = `${origin}/api/sessions/${encodeURIComponent(initial.sessionKey)}/permission`;
  suppressPermission = true;
  const [response] = await Promise.all([
    page.waitForResponse(res => res.url() === permissionUrl && res.request().method() === "POST"),
    waitForFrame("dropped-standard"),
    permissions.getByRole("button", { name: /^完全放行/ }).click()
  ]);
  assert.equal(response.status(), 200, "Real permission POST must succeed");
  assert.deepEqual(response.request().postDataJSON(), { mode: "standard" });
  const toast = page.locator(".toast-item.info").getByText("会话权限模式已切换为：完全放行", { exact: true });
  await Promise.all([fullAccess.waitFor(), toast.waitFor()]);
  assert.ok(await toast.isVisible(), "The toolbar and success toast must show the new mode together");
  assert.equal(await askSensitive.count(), 0, "Toolbar must not still show the old mode after the success toast");

  // Restore ask-risky directly on the server: the browser has no POST response
  // for this change and must receive the permission update on the same socket.
  suppressPermission = false;
  await runtime.setPermissionMode("ask-risky");
  await askSensitive.waitFor();
  assert.equal(sessionConnections, 1, "The workspace WebSocket must not reconnect");
  assert.equal(page.url(), sessionUrl, "Must stay on the original workspace draft");
  assert.equal(await page.evaluate(() => performance.timeOrigin), timeOrigin, "Must not reload");
  await composer.filter({ hasText: draftText }).waitFor();
  assert.deepEqual(promptPosts, [], "Switching permission must not submit the composer");
  assert.ok(runtime.isUnusedDraft, "Permission changes must leave the session as a draft");
  assert.deepEqual(runtime.getSnapshot().turns, []);
  await askSensitive.click();
  await permissions.getByRole("button", { name: "更改默认权限" }).click();
  const picker = page.locator("#settings-default-permission");
  await picker.waitFor();
  assert.match(await picker.innerText(), /敏感确认/);
  const saveUrl = origin + "/api/settings/default-permission";
  let saves = 0;
  page.on("request", r => {
    if (r.url() === saveUrl && r.method() === "PUT") saves++;
  });
  async function chooseFullAccess(accept) {
    await picker.click();
    let prompt;
    page.once("dialog", async dialog => {
      prompt = dialog.message();
      if (accept) await dialog.accept();
      else await dialog.dismiss();
    });
    await page.getByRole("option", { name: "完全放行", exact: true }).click();
    assert.match(prompt, /所有项目/);
  }
  await chooseFullAccess(false);
  assert.match(await picker.innerText(), /敏感确认/);
  assert.equal(saves, 0);
  const [saved] = await Promise.all([
    page.waitForResponse(r => r.url() === saveUrl && r.request().method() === "PUT"),
    chooseFullAccess(true)
  ]);
  assert.equal(saved.status(), 200);
  await picker.filter({ hasText: "完全放行" }).waitFor();
  assert.equal(saves, 1);
  assert.equal(runtime.getSnapshot().permission.baseMode, "ask-risky", "Keep explicit draft override");
  const other = path.join(root, "other-project");
  await mkdir(other);
  const secondProject = runtimes.registerProject(other);
  const next = await runtimes.createDraftSession(secondProject.projectId);
  assert.equal(next.getSnapshot().permission.baseMode, "standard");
  await page.reload();
  await picker.filter({ hasText: "完全放行" }).waitFor();
  await picker.click();
  await page.getByRole("option", { name: "只读", exact: true }).click();
  await picker.filter({ hasText: "只读" }).waitFor();
  assert.equal(next.getSnapshot().permission.baseMode, "read-only");
  assert.equal(saves, 2);
  assert.deepEqual(promptPosts, []);
  assert.deepEqual(pageErrors, [], "Uncaught browser errors");
});
