// Run after `npm run build:web`: node --test test/browser/pairing-workspace-error.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";
import { preview } from "vite";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const workspaceError = "Workspace folder is missing";
const exchangeError = "Pairing code expired";
const sessionCookie = "pi_web_sid=test-session";
let server;
let browser;
let origin;

before(async () => {
  server = await preview({ preview: { host: "127.0.0.1", port: 0, strictPort: true } });
  origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const executablePath = process.env.PI_STUDIO_SMOKE_CHROME;
  browser = await chromium.launch(executablePath ? { executablePath }
    : { channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome" });
});

after(async () => {
  try { await browser?.close(); }
  finally { await server?.close(); }
});

async function fixture(t, { cookie = false, exchangeFails = false, projectOpenFails = false, stopping = false, handleWorkspace } = {}) {
  const context = await browser.newContext({ serviceWorkers: "block" });
  t.after(() => context.close());
  context.setDefaultTimeout(5_000);
  if (cookie) {
    await context.addCookies([{ url: origin, name: "pi_web_sid", value: "test-session", httpOnly: true, sameSite: "Strict" }]);
  }
  // Keep subscriptions connected without a real daemon.
  await context.routeWebSocket("**/ws?*", () => {});
  const page = await context.newPage();
  const calls = { exchanges: [], probes: 0, projects: 0, workspace: [], pageErrors: [] };
  const authGate = page.getByRole("heading", { name: "连接本机工作台" });
  page.on("pageerror", (err) => calls.pageErrors.push(err.message));
  await context.route(/^https?:\/\//, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (!path.startsWith("/api/")) return route.continue();
    const json = (body, status = 200) => route.fulfill({ status, json: body });
    if (path === "/api/auth/exchange") {
      calls.exchanges.push(request.postDataJSON().code);
      if (exchangeFails) return json({ error: exchangeError }, 401);
      return route.fulfill({
        headers: { "Set-Cookie": `${sessionCookie}; HttpOnly; SameSite=Strict; Path=/` },
        json: { authenticated: true, csrfToken: "test-csrf", projectId: "paired" }
      });
    }
    const authenticated = (await request.headerValue("cookie"))?.split("; ").includes(sessionCookie);
    if (path === "/api/auth/session") {
      calls.probes++;
      return json(authenticated ? {
        authenticated: true, csrfToken: "test-csrf", buildId: "test-build", instanceId: "test-instance",
        stopping: stopping && calls.probes === 1
      } : { authenticated: false });
    }
    if (!authenticated) return json({ error: "Missing session cookie" }, 401);
    const handled = handleWorkspace?.({ path, url, request, json });
    if (handled !== undefined) return handled;
    if (path === "/api/projects") {
      calls.projects++;
      if (!projectOpenFails) {
        return calls.projects === 1 ? json({ error: workspaceError }, 500) : json({ projects: [] });
      }
      return json({
        projects: [{ projectId: "requested", folders: [] }, { projectId: "paired", folders: [] }],
        sessionsByProject: { requested: [{ sessionId: "requested:chat" }] }
      });
    }
    if (path.endsWith("/sessions/resume") || path.endsWith("/snapshot") || path.endsWith("/open")) {
      calls.workspace.push([path, request.headers()["x-pi-web-csrf"]]);
      return json({ error: workspaceError }, path.endsWith("/open") ? 500 : 404);
    }
    return json({ error: "Not used in this fixture" }, 503);
  });
  return { page, calls, authGate };
}

async function expectWorkspaceError(page, authGate, calls, expectedProbes) {
  const alert = page.getByRole("alert").filter({ hasText: workspaceError });
  try {
    await alert.waitFor();
  } catch (err) {
    throw new Error(`Expected a visible workspace error; probes=${calls.probes}, projects=${calls.projects}, page errors=${calls.pageErrors.join("; ")}`, { cause: err });
  }
  assert.equal(await authGate.count(), 0);
  assert.equal(calls.probes, expectedProbes, "workspace failure must not probe auth again");
  assert.equal(calls.projects, 1, "workspace failure must not automatically retry");
  assert.deepEqual(calls.pageErrors, []);
}

test("handoff success keeps auth after workspace failure and retries only the workspace", async (t) => {
  const { page, calls, authGate } = await fixture(t);
  await page.goto(`${origin}/#code=test-handoff`);
  await expectWorkspaceError(page, authGate, calls, 1); // The normal post-exchange build probe.
  assert.deepEqual(calls.exchanges, ["test-handoff"]);
  assert.equal(page.url(), `${origin}/`);

  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: workspaceError }).waitFor({ state: "hidden" });
  await page.getByRole("heading", { name: "打开第一个项目" }).waitFor();
  assert.equal(calls.projects, 2);
  assert.equal(calls.probes, 1);
  assert.deepEqual(calls.exchanges, ["test-handoff"]);
  assert.deepEqual(calls.pageErrors, []);
});

test("expired handoff waits for a stopping daemon instead of loading the workspace early", async (t) => {
  const { page, calls, authGate } = await fixture(t, {
    cookie: true, exchangeFails: true, stopping: true,
    handleWorkspace: ({ path, json }) => {
      if (path !== "/api/projects") return;
      return json({ error: calls.probes === 1 ? "Workspace requested while stopping" : workspaceError }, 500);
    }
  });
  await page.goto(`${origin}/#code=expired`);
  await page.getByRole("alert").first().waitFor();
  assert.equal(await page.getByRole("alert").first().textContent(), workspaceError);
  assert.equal(await authGate.count(), 0);
  assert.equal(calls.probes, 2);
  assert.deepEqual(calls.exchanges, ["expired"]);
  assert.equal(page.url(), `${origin}/`);
});

const projectId = "abcd";
const cwd = "/synthetic/workspace";
const project = {
  projectId, cwd, name: "Synthetic workspace", defaultFolderId: "folder", addedAt: 0, lastOpenedAt: 0,
  folders: [{ folderId: "folder", path: cwd, name: "Fixture folder", addedAt: 0 }]
};
const restoredPrompt = "Original checkpoint prompt";
const alphaDraft = "Unsent Alpha draft";
const betaDraft = "Unsent Beta draft";
const stamp = Date.UTC(2026, 0, 1);
const makeTurn = (id, text) => ({
  id, userEntryId: `entry-${id}`, userMessage: { text, timestamp: stamp, kind: "user" },
  status: "completed", assistantText: `Reply to ${text}`, thinkingBlocks: [], toolCalls: [],
  summaryLabel: "", liveStatusText: "", startedAt: stamp, completedAt: stamp + 1000, stats: {}
});
const makeSession = (sessionId, name) => ({
  projectId, projectName: project.name, cwd, sessionId, sessionKey: `${projectId}:${sessionId}`,
  sessionFile: `/synthetic/sessions/${sessionId}.jsonl`, sessionName: name, processState: "ready",
  availableModels: [], thinkingLevel: "off", availableThinkingLevels: ["off"], commands: [],
  isStreaming: false, isCompacting: false, isRetrying: false, statusLabel: "已完成",
  turns: [makeTurn("first", `${name} intro`), makeTurn("target", restoredPrompt)],
  queue: { steering: [], followUp: [] }, pendingDialogs: [], extensionStatuses: {}, extensionWidgets: [], notifications: [],
  seq: 1
});
const alpha = makeSession("alpha", "Alpha");
const beta = makeSession("beta", "Beta");
const chatUrl = (session) => `${origin}/#project=${projectId}&session=${encodeURIComponent(session)}`;
const meta = (s) => ({
  sessionId: s.sessionId, filePath: s.sessionFile, fileName: `${s.sessionId}.jsonl`, cwd,
  folderId: "folder", name: s.sessionName, firstMessage: s.turns[0].userMessage.text, messageCount: 2,
  createdAt: new Date(stamp).toISOString(), modifiedAt: new Date(stamp).toISOString(), isActiveInWeb: false
});

async function chatFixture(t, { onResume, onRevert, fileConflict = false, plannedFiles = [], tailTurnCount = 1, history = [meta(alpha), meta(beta)] } = {}) {
  const previewCalls = [];
  const revertCalls = [];
  const resumeCalls = [];
  const openCalls = [];
  let alphaSnapshot = alpha;
  const env = await fixture(t, {
    cookie: true,
    handleWorkspace: ({ path, url, request, json }) => {
      const list = { projects: [project], sessionsByProject: { [projectId]: history } };
      if (path === "/api/projects") return json(list);
      if (path.endsWith("/sessions/resume")) {
        const body = request.postDataJSON();
        resumeCalls.push(body);
        const handled = onResume?.(body, json);
        if (handled !== undefined) return handled;
        const snapshot = [alphaSnapshot, beta].find((s) => [s.sessionId, s.sessionFile].includes(body.sessionId));
        return snapshot ? json({ snapshot }) : json({ error: workspaceError }, 404);
      }
      if (path.endsWith("/open")) {
        openCalls.push(path);
        return json({ snapshot: beta });
      }
      if (path.endsWith("/snapshot")) {
        const sessionKey = decodeURIComponent(path.split("/")[3]);
        const snapshot = [alphaSnapshot, beta].find((s) => s.sessionKey === sessionKey);
        return snapshot ? json({ snapshot }) : json({ error: workspaceError }, 404);
      }
      if (path.endsWith("/checkpoint/preview")) {
        const sessionKey = decodeURIComponent(path.split("/")[3]);
        const turnId = url.searchParams.get("turnId");
        previewCalls.push([sessionKey, turnId]);
        return json({
          targetTurnId: turnId,
          targetEntryId: `entry-${turnId}`,
          activeLeafId: `${sessionKey}-leaf`,
          tailTurnCount,
          canRevert: !fileConflict,
          plannedFiles,
          blockers: fileConflict ? [{ code: "file_conflict", message: "File changed" }] : [],
          planFingerprint: `${sessionKey}-plan`
        });
      }
      if (path.endsWith("/checkpoint/revert")) {
        const body = request.postDataJSON();
        revertCalls.push([decodeURIComponent(path.split("/")[3]), body]);
        return Promise.resolve(onRevert?.()).then(() => {
          alphaSnapshot = { ...alpha, seq: 2, turns: alpha.turns.slice(0, 1) };
          return json({
            ok: true,
            checkpointId: "ckpt-1",
            snapshot: alphaSnapshot,
            revertedTurnIds: ["target"],
            revertedPaths: body.mode === "both" ? plannedFiles.map((f) => f.path) : [],
            activeLeafId: `${alpha.sessionKey}-parent`,
            editorText: restoredPrompt
          });
        });
      }
    }
  });
  const { page } = env;
  const composer = page.getByRole("textbox", { name: "消息内容", exact: true });
  const dialog = page.getByRole("dialog", { name: "撤回到输入框" });
  const confirm = dialog.getByRole("button", { name: /^(撤回到输入框|回退文件并放回输入框)$/ });
  const openCheckpoint = async () => {
    const target = page.locator("[data-turn-id=target]");
    await target.hover();
    await target.getByRole("button", { name: "修改并重新提问" }).click();
    await dialog.waitFor();
  };
  const openAlphaFromBeta = async () => {
    await page.goto(chatUrl(beta.sessionId));
    await page.getByText("Beta intro", { exact: true }).waitFor();
    const sidebar = page.getByRole("navigation", { name: "项目与会话", exact: true });
    const projectRow = sidebar.getByRole("button", { name: project.name, exact: true });
    if (await projectRow.getAttribute("aria-expanded") !== "true") await projectRow.click();
    await sidebar.getByRole("group", { name: `${project.name} 的会话`, exact: true })
      .getByRole("button", { name: /^Alpha/ }).click();
    await page.getByText("Alpha intro", { exact: true }).waitFor();
  };
  return { ...env, composer, dialog, confirm, openCheckpoint, openAlphaFromBeta, previewCalls, revertCalls, resumeCalls, openCalls };
}

test("retry preserves an explicit historical session instead of opening the default", async (t) => {
  let resumeAttempts = 0;
  const { page, resumeCalls, openCalls } = await chatFixture(t, {
    onResume: (_, json) => ++resumeAttempts === 1 ? json({ error: workspaceError }, 404) : undefined
  });
  await page.goto(chatUrl(alpha.sessionFile));
  await page.getByRole("alert").filter({ hasText: workspaceError }).waitFor();
  assert.equal(page.url(), chatUrl(alpha.sessionFile));
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByText("Alpha intro", { exact: true }).waitFor();
  assert.deepEqual(openCalls, []);
  const selection = { sessionId: alpha.sessionId, folderId: "folder", fileName: "alpha.jsonl" };
  assert.deepEqual(resumeCalls, [selection, selection]);
});

test("an unlisted historical deep link is still resumed by its saved ID", async (t) => {
  const { page, resumeCalls, openCalls } = await chatFixture(t, { history: [meta(beta)] });
  await page.goto(chatUrl(alpha.sessionId));
  await page.getByText("Alpha intro", { exact: true }).waitFor();
  assert.deepEqual(openCalls, []);
  assert.deepEqual(resumeCalls, [{ sessionId: alpha.sessionId }]);
});

test("a legacy runtime-key link still resolves without history metadata", async (t) => {
  const { page, resumeCalls, openCalls } = await chatFixture(t, { history: [meta(beta)] });
  await page.goto(chatUrl(alpha.sessionKey));
  await page.getByText("Alpha intro", { exact: true }).waitFor();
  assert.deepEqual(openCalls, []);
  assert.deepEqual(resumeCalls, []);
});

test("a stale missing-session URL falls back to the project default instead of a blank screen", async (t) => {
  const { page, resumeCalls, openCalls } = await chatFixture(t, { history: [meta(beta)] });
  await page.goto(chatUrl("deleted-or-empty-draft"));
  await page.getByText("Beta intro", { exact: true }).waitFor();
  assert.equal(page.url(), chatUrl(beta.sessionId));
  assert.deepEqual(resumeCalls, [{ sessionId: "deleted-or-empty-draft" }]);
  assert.deepEqual(openCalls, [`/api/projects/${projectId}/open`]);
});

test("a detached-folder session URL falls back to the project default instead of failing", async (t) => {
  const detachedAlpha = { ...meta(alpha), detached: true };
  const { page, resumeCalls, openCalls } = await chatFixture(t, { history: [detachedAlpha, meta(beta)] });
  await page.goto(chatUrl(alpha.sessionId));
  await page.getByText("Beta intro", { exact: true }).waitFor();
  assert.equal(page.url(), chatUrl(beta.sessionId));
  assert.deepEqual(resumeCalls, []);
  assert.deepEqual(openCalls, [`/api/projects/${projectId}/open`]);
});

test("Back dismisses a rewind dialog rather than retargeting a shared turn ID", async (t) => {
  const { page, openAlphaFromBeta, openCheckpoint, dialog, previewCalls, revertCalls } = await chatFixture(t, {
    tailTurnCount: 2
  });
  await openAlphaFromBeta();
  await openCheckpoint();
  await page.goBack();
  await page.getByText("Beta intro", { exact: true }).waitFor();
  await dialog.waitFor({ state: "hidden" });
  assert.deepEqual(previewCalls, [[alpha.sessionKey, "target"]]);
  assert.deepEqual(revertCalls, []);
});

test("pencil fast-rewinds the latest clean turn straight to the composer while preserving unsent drafts", async (t) => {
  const { page, composer, revertCalls, previewCalls } = await chatFixture(t);
  await page.goto(chatUrl(alpha.sessionId));
  await composer.fill(alphaDraft);
  const target = page.locator("[data-turn-id=target]");
  await target.hover();
  await target.getByRole("button", { name: "修改并重新提问" }).click();
  await composer.filter({ hasText: /^Unsent Alpha draft\s+Original checkpoint prompt$/ }).waitFor();
  assert.equal(await page.locator("[data-turn-id=target]").count(), 0);
  assert.equal(await page.getByRole("dialog", { name: "撤回到输入框" }).count(), 0);
  assert.deepEqual(previewCalls, [[alpha.sessionKey, "target"]]);
  assert.deepEqual(revertCalls, [[alpha.sessionKey, {
    turnId: "target", expectedLeafId: `${alpha.sessionKey}-leaf`, mode: "conversation"
  }]]);
});

for (const mode of ["conversation", "both"]) {
  test("pencil with file edits opens scope modal and returns prompt to composer: " + mode, async (t) => {
    const { page, composer, dialog, confirm, revertCalls, previewCalls } = await chatFixture(t, {
      plannedFiles: [{ path: "src/app.ts", action: "restore", turnCount: 1 }]
    });
    await page.goto(chatUrl(alpha.sessionId));
    await composer.fill(alphaDraft);
    const target = page.locator("[data-turn-id=target]");
    await target.hover();
    await target.getByRole("button", { name: "修改并重新提问" }).click();
    await dialog.waitFor();
    const choices = dialog.getByRole("radio");
    // Defaults to joint file rollback when files changed and preflight passed
    assert.equal(await choices.nth(1).isChecked(), true);
    if (mode === "conversation") {
      await choices.nth(0).check();
    }
    await confirm.click();
    await dialog.waitFor({ state: "hidden" });
    await composer.filter({ hasText: /^Unsent Alpha draft\s+Original checkpoint prompt$/ }).waitFor();
    assert.equal(await page.locator("[data-turn-id=target]").count(), 0);
    assert.equal(page.url(), chatUrl(alpha.sessionId));
    // Pre-fetched preview reused with zero redundant preview calls
    assert.deepEqual(previewCalls, [[alpha.sessionKey, "target"]]);
    assert.deepEqual(revertCalls, [[alpha.sessionKey, {
      turnId: "target",
      expectedLeafId: `${alpha.sessionKey}-leaf`,
      mode,
      ...(mode === "both" ? { planFingerprint: `${alpha.sessionKey}-plan` } : {})
    }]]);
  });
}

test("a file conflict disables joint file rollback and defaults to conversation-only rewind to composer", async (t) => {
  const { page, composer, dialog, confirm, revertCalls } = await chatFixture(t, { fileConflict: true });
  await page.goto(chatUrl(alpha.sessionId));
  await composer.fill(alphaDraft);
  const row = page.locator("[data-turn-id=target]");
  await row.hover();
  await row.getByRole("button", { name: "修改并重新提问" }).click();
  await dialog.waitFor();
  await dialog.getByText("File changed", { exact: false }).waitFor();
  assert.ok(await dialog.getByRole("radio").nth(1).isDisabled());
  assert.equal(await dialog.getByRole("radio").nth(0).isChecked(), true);
  await confirm.click();
  await dialog.waitFor({ state: "hidden" });
  await composer.filter({ hasText: /^Unsent Alpha draft\s+Original checkpoint prompt$/ }).waitFor();
  assert.deepEqual(revertCalls, [[alpha.sessionKey, {
    turnId: "target", expectedLeafId: `${alpha.sessionKey}-leaf`, mode: "conversation"
  }]]);
});

test("a delayed checkpoint cannot pull Back forward or close a newer dialog", async (t) => {
  let release;
  const pendingRevert = new Promise((resolve) => { release = resolve; });
  t.after(release);
  const { page, composer, dialog, openAlphaFromBeta, openCheckpoint, confirm, revertCalls } = await chatFixture(t, {
    tailTurnCount: 2,
    onRevert: () => pendingRevert
  });
  await openAlphaFromBeta();
  await composer.fill(alphaDraft);
  await openCheckpoint();
  const submitted = page.waitForRequest((req) => req.url().endsWith("/checkpoint/revert"));
  await confirm.click();
  await submitted;
  await page.goBack();
  await page.getByText("Beta intro", { exact: true }).waitFor();
  await dialog.waitFor({ state: "hidden" });
  await composer.fill(betaDraft);
  await openCheckpoint();
  release();
  await page.getByText("已撤回 1 轮到输入框（原回答保留在 /tree）", { exact: true }).waitFor();
  assert.equal(await confirm.isEnabled(), true);
  assert.equal(page.url(), chatUrl(beta.sessionId));
  assert.equal(await composer.textContent(), betaDraft);
  assert.deepEqual(revertCalls.map(([sessionKey]) => sessionKey), [alpha.sessionKey]);
  await dialog.getByRole("button", { name: "关闭", exact: true }).click();
  await page.goForward();
  await page.getByText("Alpha intro", { exact: true }).waitFor();
  await composer.filter({ hasText: /^Unsent Alpha draft\s+Original checkpoint prompt$/ }).waitFor();
  assert.equal(await page.locator("[data-turn-id=target]").count(), 0);
});

test("settings handoff keeps its route and opens the project from the exchange", async (t) => {
  const { page, calls, authGate } = await fixture(t, { projectOpenFails: true });
  await page.goto(`${origin}/settings/appearance#code=test-handoff`);
  await expectWorkspaceError(page, authGate, calls, 1);
  assert.equal(page.url(), `${origin}/settings/appearance`);
  assert.deepEqual(calls.workspace, [["/api/projects/paired/open", "test-csrf"]]);
});

test("expired handoff without a cookie still reports the exchange error", async (t) => {
  const { page, calls, authGate } = await fixture(t, { exchangeFails: true });
  await page.goto(`${origin}/#code=expired`);
  await authGate.waitFor();
  await page.getByRole("alert").filter({ hasText: exchangeError }).waitFor();
  assert.equal(page.url(), `${origin}/`);
  assert.equal(calls.probes, 1);
  assert.equal(calls.projects, 0);
});

test("manual pairing reports a workspace error outside the auth gate", async (t) => {
  const { page, calls, authGate } = await fixture(t);
  await page.goto(origin);
  await authGate.waitFor();
  await page.getByText("使用其他浏览器或配对码", { exact: true }).click();
  await page.getByLabel("一次性配对码", { exact: true }).fill("TEST-CODE");
  await page.getByRole("button", { name: "连接工作台", exact: true }).click();
  await expectWorkspaceError(page, authGate, calls, 1); // Only the initial cookie probe.
  assert.deepEqual(calls.exchanges, ["TEST-CODE"]);
});

test("cookie-only startup uses the same workspace error without re-probing auth", async (t) => {
  const { page, calls, authGate } = await fixture(t, { cookie: true });
  await page.goto(origin);
  await expectWorkspaceError(page, authGate, calls, 1);
  assert.deepEqual(calls.exchanges, []);
});
