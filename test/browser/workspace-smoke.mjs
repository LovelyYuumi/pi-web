// Run after `npm run build`: node test/browser/workspace-smoke.mjs [path/to/cli.js-or-piw]
// CI requires Playwright's Chromium. Locally, system Chrome is a fallback or
// PI_STUDIO_SMOKE_CHROME=/path/to/executable can select a browser explicitly.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const exec = promisify(execFile);
const repo = fileURLToPath(new URL("../../", import.meta.url));
const cli = process.argv[2] ? path.resolve(process.argv[2]) : path.join(repo, "dist", "cli.js");
const pi = path.join(repo, "test", "fixtures", "fake-pi.mjs");
const uiTimeoutMs = 15_000;
const A = { name: "workspace-alpha", file: "alpha.txt", draft: "Unsent alpha draft" };
const B = { name: "workspace-beta", file: "beta.md", draft: "Unsent beta draft" };
const original = "alpha-original-line";
const historical = "alpha-first-edit-line";
const latest = "alpha-later-edit-line";
const firstPrompt = "Alpha historical edit";
const secondPrompt = "Alpha later edit";
const followupPrompt = "Alpha follow-up without file edits";
const betaPrompt = "Beta fixture chat";
const betaHeading = "beta-distinct-source";
const betaSource = `# ${betaHeading}`;

function isolatedEnv(root) {
  const keep = /^(path|systemroot|windir|comspec|pathext|programfiles(?:\(x86\))?|programw6432|systemdrive|lang|lc_ctype)$/i;
  const system = Object.fromEntries(Object.entries(process.env).filter(([name]) => keep.test(name)));
  const pathKey = Object.keys(system).find(name => name.toLowerCase() === "path") ?? "PATH";
  system[pathKey] = [path.dirname(process.execPath), system[pathKey]].filter(Boolean).join(path.delimiter);
  const home = path.join(root, "home");
  const temp = path.join(root, "tmp");
  return {
    ...system,
    HOME: home, USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"), XDG_STATE_HOME: path.join(home, "state"),
    TMPDIR: temp, TMP: temp, TEMP: temp,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, "empty-gitconfig"),
    PI_WEB_STATE_DIR: path.join(root, "state"), PI_CODING_AGENT_DIR: path.join(root, "agent"),
    NO_COLOR: "1"
  };
}

async function smoke(root) {
  const env = isolatedEnv(root);
  const runCli = async (...args) => {
    try {
      return (await exec(process.execPath, [cli, ...args], {
        cwd: root, env, timeout: 45_000, windowsHide: true
      })).stdout;
    } catch (error) {
      // A CLI failure can carry a pairing code or handoff URL in captured output.
      throw new Error(`piw ${args[0]} failed (${error.signal ?? error.code ?? "unknown status"})`);
    }
  };
  const open = (project, port) => runCli(path.join(root, project.name), "--offline", "--pi-bin", pi,
    "--no-open", "--port", String(port));
  const daemonInfo = async () => JSON.parse(await readFile(path.join(env.PI_WEB_STATE_DIR, "daemon.json"), "utf8"));
  let browser;
  let daemonAttempted = false;
  const pageErrors = [];
  let stage = "initialize fixtures";
  const cleanupErrors = [];
  try {
    await Promise.all([
      env.HOME, env.TMPDIR, env.APPDATA, env.LOCALAPPDATA, env.PI_CODING_AGENT_DIR,
      path.join(root, A.name), path.join(root, B.name)
    ].map(dir => mkdir(dir, { recursive: true })));
    await Promise.all([
      writeFile(path.join(root, A.name, A.file), `${original}\n`),
      writeFile(path.join(root, B.name, B.file), `${betaSource}\n`)
    ]);

    stage = "launch isolated Chromium";
    const executablePath = process.env.PI_STUDIO_SMOKE_CHROME;
    const useBundledChromium = process.env.CI || existsSync(chromium.executablePath());
    const launchTarget = executablePath ? { executablePath }
      : { channel: useBundledChromium ? "chromium" : "chrome" };
    browser = await chromium.launch({ ...launchTarget, headless: true, env });
    console.log(`Browser: ${launchTarget.channel ?? "explicit executable"} ${browser.version()}`);

    stage = "Q1a: pair from a fresh browser context";
    daemonAttempted = true;
    await open(B, 0); // Register both workspaces before loading the UI.
    const before = await daemonInfo();
    const output = await open(A, before.port);
    const pairCode = output.match(/：([A-Z0-9]{4}-[A-Z0-9]{4})\s*$/m)?.[1];
    assert.ok(pairCode, "piw --no-open did not print a manual pairing code");
    const origin = `http://127.0.0.1:${before.port}`;
    const context = await browser.newContext({ viewport: { width: 1720, height: 1000 }, serviceWorkers: "block" });
    context.setDefaultTimeout(uiTimeoutMs);
    await context.route(/^https?:\/\//, route => {
      return new URL(route.request().url()).origin === origin ? route.continue() : route.abort();
    });
    const page = await context.newPage();
    page.on("pageerror", error => pageErrors.push(error.message));
    await page.goto(origin);
    await page.getByText("使用其他浏览器或配对码", { exact: true }).click();
    await page.getByLabel("一次性配对码", { exact: true }).fill(pairCode).catch(() => {
      throw new Error("Could not fill manual pairing code");
    });
    await page.getByRole("button", { name: "连接工作台", exact: true }).click();

    const composer = page.getByRole("textbox", { name: "消息内容", exact: true });
    const sidebar = page.getByRole("navigation", { name: "项目与会话", exact: true });
    const pane = page.locator("#workspace-workbench");
    const tabs = pane.getByRole("tablist", { name: "工作台", exact: true });
    const tab = (name, selected) => tabs.getByRole("tab", { name, exact: true, selected });
    const project = ({ name }) => sidebar.getByRole("button", { name, exact: true });
    const activeProject = ({ name }) => sidebar.getByRole("button", { name, exact: true, current: true });
    const send = async (text, replyPrefix) => {
      await composer.fill(text);
      await page.getByRole("button", { name: "发送消息", exact: true }).click();
      await page.getByText(replyPrefix, { exact: false }).waitFor();
    };
    const b64 = (text) => Buffer.from(text).toString("base64");
    const editPrompt = (label, from, to) => `${label} [EDIT:relPath=${A.file}:find=${b64(from)}:replace=${b64(to)}]`;
    const currentDraft = ({ draft }) => composer.filter({ hasText: new RegExp(`^${draft}$`) }).waitFor();
    const historyButton = async (workspace, title) => {
      const row = project(workspace);
      if (await row.getAttribute("aria-expanded") !== "true") await row.click();
      return sidebar.getByRole("group", { name: `${workspace.name} 的会话`, exact: true })
        .getByRole("button", { name: new RegExp(`^${title}`) });
    };
    const history = async (workspace, title) => {
      await (await historyButton(workspace, title)).click();
      await activeProject(workspace).waitFor();
    };
    const assertDiff = async (removed, added) => {
      await pane.waitFor();
      await tab("变更", true).waitFor();
      const diff = pane.locator(".wb-review-content");
      // Match the signed code cells, not the prompt, tool card, or a worktree preview.
      try {
        await diff.locator(".diff-del .wb-line-code, .diff-del .wb-diff-split-code").getByText(removed, { exact: true }).waitFor();
        await diff.locator(".diff-add .wb-line-code, .diff-add .wb-diff-split-code").getByText(added, { exact: true }).waitFor();
      } catch (error) {
        const actual = (await diff.allInnerTexts()).join(" ").slice(0, 500);
        throw new Error(`Expected Diff -${removed} +${added}; rendered: ${actual}`, { cause: error });
      }
    };
    const review = (title) => page.locator("[data-turn-id]").filter({ hasText: title })
      .getByRole("button", { name: "审查", exact: true }).click();
    await activeProject(A).waitFor();
    const permissionButton = page.getByRole("button", { name: "敏感确认", exact: true });
    await permissionButton.waitFor();

    stage = "W1: short and narrow permission popover remains accessible";
    await page.setViewportSize({ width: 640, height: 520 });
    await permissionButton.click();
    const permissionPanel = page.getByRole("dialog", { name: "本地权限模式", exact: true });
    await permissionPanel.waitFor();
    const triggerBox = await permissionButton.boundingBox();
    const panelBox = await permissionPanel.boundingBox();
    assert.ok(triggerBox && panelBox, "Missing permission trigger or popup bounds");
    assert.ok(panelBox.x >= 0 && panelBox.y >= 0 && panelBox.x + panelBox.width <= 641 && panelBox.y + panelBox.height <= 521,
      `Permission popup clipped at a short/narrow viewport: ${JSON.stringify(panelBox)}`);
    assert.ok(panelBox.y + panelBox.height <= triggerBox.y + 1 || panelBox.y >= triggerBox.y + triggerBox.height - 1,
      "Permission popup covered the trigger");
    await page.keyboard.press("Escape");
    await permissionPanel.waitFor({ state: "hidden" });
    await page.setViewportSize({ width: 1720, height: 1000 });
    console.log("PASS W1: permission popover stays in view and Escape closes it at 640×520");

    stage = "Q1a: send edit and open turn Diff";
    await send(editPrompt(firstPrompt, original, historical), `已处理：${firstPrompt}`);
    assert.equal(await readFile(path.join(root, A.name, A.file), "utf8"), `${historical}\n`);
    await page.locator(".header-summary-trigger").click();
    const overview = page.locator(".header-summary-card:visible");
    await overview.locator(".header-summary-section .overview-filters button").last().click();
    await overview.locator(".header-summary-review").click();
    await assertDiff(original, historical);
    console.log("PASS Q1a: manual pairing → composer → fixture file edit → signed turn Diff");

    stage = "W1: put a line comment into the current chat draft without submitting";
    const comment = "Keep the fixture line easy to read";
    await pane.getByRole("button", { name: "批注新版第 1 行", exact: true }).click();
    await pane.getByPlaceholder("给这行代码留意见…", { exact: true }).fill(comment);
    await pane.getByRole("button", { name: "将 1 条批注加入对话", exact: true }).click();
    await composer.filter({ hasText: new RegExp(comment) }).waitFor();
    assert.equal(await page.locator("[data-turn-id]").filter({ hasText: comment }).count(), 0,
      "Adding a comment to the composer must not submit it");
    console.log("PASS W1: anchored review comment joins the draft without sending");

    stage = "Q1b: distinguish historical Diff from the latest file and cumulative session Diff";
    await send(editPrompt(secondPrompt, historical, latest), `已处理：${secondPrompt}`);
    assert.equal(await readFile(path.join(root, A.name, A.file), "utf8"), `${latest}\n`);
    await review(firstPrompt);
    await assertDiff(original, historical);
    // The daemon only renders transcript diffs for unchanged targets after a restart.
    // Keep the later edit's target intact and review it from a non-latest chat turn.
    await send(followupPrompt, `已处理：${followupPrompt}`);
    await review(secondPrompt);
    await assertDiff(historical, latest);
    await composer.fill(A.draft);

    stage = "Q1b: switch A → B → A → B → A, preserving separate tabs and drafts";
    await project(B).hover();
    await sidebar.getByRole("button", { name: `在 ${B.name} 中新建会话`, exact: true }).click();
    await activeProject(B).waitFor();
    await pane.waitFor({ state: "hidden" });
    await send(betaPrompt, `已处理：${betaPrompt}`);
    await page.getByRole("button", { name: "打开工作台", exact: true }).click();
    await pane.getByRole("button", { name: "新建标签页", exact: true }).click();
    await pane.getByPlaceholder("搜索项目文件…", { exact: true }).fill(B.file);
    await pane.locator(".wb-launcher-results").getByRole("button", { name: `${B.file} ${B.file}`, exact: true }).click();
    await pane.getByRole("heading", { name: betaHeading, exact: true }).waitFor();
    await pane.getByRole("button", { name: "查看源码", exact: true }).click();
    const assertBetaPane = async () => {
      await tab(B.file, true).waitFor();
      await pane.getByRole("button", { name: "渲染预览", exact: true }).waitFor();
      assert.equal(await pane.getByRole("heading", { name: betaHeading, exact: true }).count(), 0);
      assert.equal(await tab("变更").count(), 0, "A's Changes tab leaked into B");
    };
    await assertBetaPane();
    await composer.fill(B.draft);

    stage = "Q1a: cancelling a dirty-file navigation preserves the file draft";
    await pane.getByRole("button", { name: "编辑", exact: true }).click();
    const editor = pane.locator(".wb-editor-wrap textarea");
    const dirtySource = "Unsaved fixture file text";
    await editor.fill(dirtySource);
    await pane.getByText("未保存", { exact: true }).waitFor();
    const toAlpha = await historyButton(A, firstPrompt);
    const decline = page.waitForEvent("dialog").then(async dialog => {
      const message = dialog.message();
      await dialog.dismiss();
      assert.match(message, /未保存/);
    });
    await Promise.all([decline, toAlpha.click()]);
    await activeProject(B).waitFor();
    assert.equal(await editor.inputValue(), dirtySource);
    assert.equal(await readFile(path.join(root, B.name, B.file), "utf8"), `${betaSource}\n`);
    const discard = page.waitForEvent("dialog").then(dialog => dialog.accept());
    await Promise.all([discard, toAlpha.click()]);
    await activeProject(A).waitFor();
    console.log("PASS Q1a: Markdown source mode persists; dirty-file switch requires confirmation");
    const assertAlphaPane = async () => {
      await assertDiff(historical, latest);
      assert.equal(await tab(B.file).count(), 0, "B's file tab leaked into A");
      assert.equal(await pane.locator(".wb-review-content").getByText(original, { exact: true }).count(), 0,
        "Cumulative session Diff replaced the selected turn Diff");
      await currentDraft(A);
    };
    await assertAlphaPane();
    await history(B, betaPrompt);
    await assertBetaPane();
    await currentDraft(B);
    await history(A, firstPrompt);
    await assertAlphaPane();

    stage = "Q1b: reload the A session with its historical Diff and draft";
    await page.reload();
    await activeProject(A).waitFor();
    await assertAlphaPane();
    console.log("PASS Q1b: A/B tabs and unsent drafts isolated; A historical Diff and draft survive reload");

    stage = "Q1b: same-port daemon restart and browser reconnect";
    // Make a post-reload draft change so restart has its own persistence assertion.
    A.draft = "Unsent alpha draft after reload";
    await composer.fill(A.draft);
    const secondPage = await context.newPage();
    secondPage.on("pageerror", error => pageErrors.push(error.message));
    await secondPage.goto(page.url());
    const secondComposer = secondPage.getByRole("textbox", { name: "消息内容", exact: true });
    await secondComposer.waitFor();
    await secondPage.locator("[data-turn-id]").filter({ hasText: followupPrompt }).waitFor();
    const pages = [page, secondPage];
    const previousOrigins = await Promise.all(pages.map(tab => tab.evaluate(() => performance.timeOrigin)));
    await Promise.all([
      ...pages.map((tab, index) => tab.waitForFunction(
        previous => performance.timeOrigin !== previous, previousOrigins[index], { timeout: 35_000 }
      )),
      runCli("restart", "--port", String(before.port))
    ]);
    const after = await daemonInfo();
    assert.equal(after.port, before.port, "Daemon restarted on a different port");
    assert.notEqual(after.instanceId, before.instanceId, "Daemon instance did not change");
    await activeProject(A).waitFor();
    await assertAlphaPane();
    await page.getByRole("button", { name: "敏感确认", exact: true }).waitFor();
    const restoredTurn = secondPage.locator("[data-turn-id]").filter({ hasText: followupPrompt });
    await restoredTurn.waitFor();
    assert.equal(await restoredTurn.count(), 1, "Reconnection duplicated a submitted turn");
    assert.deepEqual(pageErrors, [], "Uncaught browser errors");
    console.log("PASS Q1b: two tabs reconnect; historical Diff and current draft survive without duplicate turns");

    stage = "Execution policy: pool, confirmation, budget and evidence";
    await page.setViewportSize({width: 1120, height: 740});
    await page.locator(".workbench-drawer-scrim").waitFor();
    await page.bringToFront();
    await page.locator(".wb-pane-close:focus").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".workbench-drawer-scrim").waitFor({state:"hidden"});
    const strategy = page.locator("dialog.execution-dialog");
    const openStrategy = async () => {
      await page.locator(".picker-trigger-unified").click();
      await page.locator(".exec-launch").click();
      await strategy.waitFor();
    };
    await openStrategy();
    await strategy.getByRole("button", {name:"省钱",exact:true}).click();
    await strategy.locator(".exec-choice input").first().check();
    await strategy.locator(".exec-budgets input").first().fill("0.000001");
    const folding = strategy.getByRole("checkbox",{name:"精简重复工具日志"});
    assert.ok(await folding.isChecked());
    const reads = strategy.getByRole("checkbox",{name:"复用相同文件内容"});
    assert.ok(await reads.isChecked());
    await reads.uncheck();
    assert.ok(await folding.isChecked());
    await folding.uncheck();
    if (process.env.PI_STUDIO_TEST_SHOTS) await page.screenshot({ path: path.join(process.env.PI_STUDIO_TEST_SHOTS,"strategy.png") });
    await strategy.getByRole("button",{name:"保存",exact:true}).click();
    await strategy.waitFor({state:"hidden"});
    await page.locator(".exec-active").waitFor();
    const testPrompt = "检查切换会话时的草稿 [TEST_FAIL]";
    const submit = page.getByRole("button",{name:"发送消息",exact:true});
    await composer.fill(testPrompt);
    await submit.click();
    const decision = page.getByRole("alertdialog").filter({hasText:"预计超出已设预算"});
    await decision.waitFor();
    await decision.getByRole("button",{name:"拒绝",exact:true}).click();
    await decision.waitFor({state:"hidden"});
    await composer.filter({hasText:"检查切换会话"}).waitFor();
    assert.equal(await page.locator("[data-turn-id]").filter({hasText:testPrompt}).count(),0);
    await submit.click();
    await decision.getByRole("button",{name:"仅本次任务使用",exact:true}).click();
    const result = page.locator(".task-result").filter({hasText:"1 项测试失败"}).last();
    await result.getByRole("button",{name:"继续修复",exact:true}).waitFor();
    await result.locator("summary").click();
    await result.getByText("退出码 1",{exact:false}).waitFor();
    await result.getByText("vitest run composer-drafts.test.ts",{exact:true}).waitFor();
    assert.equal(await result.locator("pre").isVisible(),true);
    if (process.env.PI_STUDIO_TEST_SHOTS) await page.screenshot({ path: path.join(process.env.PI_STUDIO_TEST_SHOTS,"result.png") });
    await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
    await page.setViewportSize({width:390,height:700});
    await openStrategy();
    assert.equal(await folding.isChecked(),false);
    assert.equal(await reads.isChecked(),false);
    await reads.check();
    assert.equal(await folding.isChecked(),false);
    const fits = await strategy.evaluate(el=>el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().bottom <= innerHeight);
    assert.ok(fits,"Execution preferences clipped");
    if (process.env.PI_STUDIO_TEST_SHOTS) await page.screenshot({ path: path.join(process.env.PI_STUDIO_TEST_SHOTS,"small.png") });
    await page.keyboard.press("Escape");
    await strategy.waitFor({state:"hidden"});
    await page.reload();
    await page.locator(".exec-active").waitFor();
    const reloaded = page.locator(".task-result").filter({hasText:"1 项测试失败"}).last();
    await reloaded.locator("summary").click();
    await reloaded.locator(".task-check").first().waitFor();
    const details = reloaded.locator("xpath=ancestor::article[1]").locator(".turn-tps-info-btn");
    await details.click();
    await page.getByRole("tab", {name:"Token 与费用"}).click();
    await page.locator(".turn-usage-heading").waitFor();
    await page.keyboard.press("Escape");
    assert.equal(await reloaded.locator("details[open]").count(),1);
    await composer.fill("保留这段草稿");
    await reloaded.getByRole("button",{name:"继续修复",exact:true}).click();
    await composer.filter({hasText:"vitest run composer-drafts.test.ts"}).waitFor();
    assert.ok((await composer.innerText()).includes("保留这段草稿"));
    assert.equal(await page.locator(".ext-dialog-banner").count(),0);
    assert.deepEqual(pageErrors, [], "Errors after routing");
    console.log("PASS execution policy: confirmation, no draft loss, test evidence and compact viewport");
  } catch (error) {
    throw new Error(`${stage} failed${pageErrors.length ? ` (browser errors: ${pageErrors.join("; ")})` : ""}`, { cause: error });
  } finally {
    await browser?.close().catch(error => cleanupErrors.push(error));
    if (daemonAttempted) await runCli("stop").catch(error => cleanupErrors.push(error));
    if (cleanupErrors.length) {
      // Do not remove state from under a daemon that refused a graceful stop.
      console.error(`Cleanup failed; retained isolated fixture at ${root}`, ...cleanupErrors);
      process.exitCode = 1;
    } else {
      await rm(root, { recursive: true, force: true });
    }
  }
}

assert.ok(existsSync(cli) && existsSync(path.join(path.dirname(realpathSync(cli)), "web", "index.html")),
  "Run npm run build first or pass the installed CLI path with its packaged web assets");
await smoke(await mkdtemp(path.join(tmpdir(), "pi-studio-browser-smoke-")));
