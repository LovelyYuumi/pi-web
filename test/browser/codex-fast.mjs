// Run after npm run build with Pi 1.10.0 on PATH. No model requests or user credentials.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startPiWebServer } from "../../dist/daemon.js";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const root = await realpath(await mkdtemp(join(tmpdir(), "pi-codex-fast-")));
const agent = join(root, "agent");
const cwd = join(root, "sample");
const shots = process.env.PI_STUDIO_TEST_SHOTS;
const errors = [];
let daemon, browser;
try {
  await mkdir(agent);
  await mkdir(cwd);
  process.env.CODEX_HOME = root;
  await writeFile(join(agent, "auth.json"), JSON.stringify({
    "openai-codex": { type:"oauth", access:"fixture", refresh:"fixture", expires:4102444800000 }
  }));
  await writeFile(join(agent, "settings.json"), JSON.stringify({
    defaultProvider:"openai-codex", defaultModel:"gpt-6.2-sol", defaultThinkingLevel:"high"
  }));
  daemon = await startPiWebServer({
    stateDir:join(root,"state"), preferredPort:0, strictPort:true, offline:true, writeStateFiles:false,
    agentDirOverride:agent, sessionDirOverride:join(root,"sessions"), piBin:"pi"
  });
  const {projectId} = daemon.runtimes.registerProject(cwd);
  browser = await chromium.launch({channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome"});
  const context = await browser.newContext({viewport:{width:1250, height:860},colorScheme:"light"});
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === daemon.url ? route.continue() : route.abort());
  await context.addInitScript(() => {
    localStorage.setItem("pi-studio:welcome-guide:v1",JSON.stringify({completed:true,activeStep:7,steps:{}}));
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on("pageerror", e => errors.push(e.message));
  const {handoffCode} = daemon.auth.mintHandoff(projectId);
  await page.goto(daemon.url + "/#code=" + handoffCode);
  const trigger = page.locator(".picker-trigger-unified");
  const fast = page.getByRole("switch", {name:"Codex Fast"});
  const picker = page.locator(".picker-popover-unified");
  const lightning = trigger.locator(".codex-fast-indicator");
  const enabled = () => page.locator('.codex-fast[aria-checked="true"]').waitFor();
  const disabled = () => page.locator('.codex-fast[aria-checked="false"]').waitFor();
  try {
    await trigger.click();
    await disabled();
    const thinking = await trigger.locator(".picker-trigger-thinking").innerText();
    await fast.click();
    await enabled();
    await lightning.waitFor();
    assert.equal(await trigger.locator(".picker-trigger-thinking").innerText(),thinking);
    if (shots) await picker.screenshot({path:join(shots,"codex-fast.png")});
    await fast.focus();
    await page.keyboard.press("Space");
    await disabled();
    await lightning.waitFor({state:"hidden"});
    await fast.click();
    await enabled();
    await page.keyboard.press("Escape");
    await picker.waitFor({state:"hidden"});
    await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
    await page.setViewportSize({width:390,height:720});
    await trigger.click();
    await enabled();
    assert.ok(await fast.evaluate(el => {
      const r=el.getBoundingClientRect();
      return r.left >= 0 && r.right <= innerWidth && r.bottom <= innerHeight && r.top >= 0;
    }));
    if (shots) await page.screenshot({path:join(shots,"codex-fast-small.png")});
    const codexGroup = picker.locator(".picker-group").filter({ has: page.getByText("openai-codex", {exact:true}) });
    await codexGroup.getByRole("option").filter({hasText:"GPT-6.2 Astra"}).click();
    await trigger.filter({hasText:"GPT-6.2 Astra"}).waitFor();
    await trigger.click();
    await disabled();
    await picker.locator(".picker-search-input").fill("fast");
    assert.ok(await picker.locator(".codex-fast-tag").count() >= 2);
    await picker.locator(".picker-search-input").fill("");
    const other = picker.locator(".picker-group").filter({has: page.getByText("openai", {exact:true})});
    if (await other.count()) {
      await other.getByRole("option").filter({hasText:"GPT-6.2 Sol"}).first().click();
      await trigger.filter({hasText:"GPT-6.2 Sol"}).waitFor();
      await trigger.click();
      await picker.waitFor();
      assert.equal(await fast.count(),0);
    }
    assert.deepEqual(errors, []);
    console.log("PASS Codex Fast: real Pi subscription model picker, keyboard, thinking, narrow layout and switch reset");
  } catch (error) {
    if (shots) await page.screenshot({path:join(shots,"codex-fast-debug.png")});
    throw error;
  }
} finally {
  await browser?.close();
  await daemon?.stop();
  await rm(root, {recursive:true,force:true});
}
