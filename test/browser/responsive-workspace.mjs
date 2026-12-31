// Local fixtures only. Run after build with node test/browser/responsive-workspace.mjs.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { startPiWebServer } from "../../dist/daemon.js";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const piBin = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const root = await realpath(await mkdtemp(join(tmpdir(),"pi-studio-layout-")));
const shots = process.env.PI_STUDIO_TEST_SHOTS;
const sizes = [
  [1512,850], [1440,794], [1366,650], [1280,680], [1229,650], [1228,650],
  [1101,610], [1100,610], [1024,576], [761,500], [760,500], [640,400],
  [390,700], [320,510], [844,310], [1920,990], [2560,1340]
];
let browser;
const errors = [];
async function resize(page, [width,height]) {
  await page.setViewportSize({width,height});
  await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))));
}
async function visible(locator, label) {
  await locator.waitFor();
  const ok = await locator.evaluate(el => {
    const r = el.getBoundingClientRect();
    return r.left >= -1 && r.top >= -1 && r.right <= innerWidth + 1 && r.bottom <= innerHeight + 1 &&
      el.contains(document.elementFromPoint(r.x + r.width/2, r.y + r.height/2));
  });
  assert.ok(ok, label + " is clipped or obscured");
}
async function capture(page, name) {
  if (shots) await page.screenshot({path:join(shots, name + ".png"),scale:"css"});
}
async function checkBackdrop(page, mode) {
  await page.locator(`html[data-visual-mode="${mode}"]`).waitFor();
  const colors = await page.locator(".composer-dock").evaluate(dock => {
    const style = getComputedStyle(dock);
    return [style.backgroundColor, style.backgroundImage, getComputedStyle(dock.querySelector(".composer-box")).backgroundColor];
  });
  assert.equal(colors[0], "rgba(0, 0, 0, 0)", mode + " dock masks the backdrop");
  assert.equal(colors[1], "none");
  assert.notEqual(colors[2], "rgba(0, 0, 0, 0)", mode + " input lost its own surface");
}
async function checkFeedSeam(page, label) {
  const {left, right, top} = await page.locator(".composer-dock").evaluate(el => el.getBoundingClientRect().toJSON());
  // Compare both gutters to the same frame without the feed and composer.
  // Suppress only moving particles and glyphs, keeping the actual theme gradients.
  const still = ".prism-backdrop-canvas { visibility: hidden !important; }";
  for (const x of [Math.ceil(left)+62, Math.floor(right)-100]) {
    const clip = {x, y:Math.floor(top)-48, width:32, height:80};
    const actual = await page.screenshot({clip, style:still});
    const reference = await page.screenshot({clip, style:still + ".conversation-reading { visibility: hidden !important; }"});
    if (actual.equals(reference)) continue;
    // Compositing the live feed can round individual channels by one level.
    const delta = await page.evaluate(async images => {
      const [a,b] = await Promise.all(images.map(async data => {
        const bytes = Uint8Array.from(atob(data), c => c.charCodeAt(0));
        const bitmap = await createImageBitmap(new Blob([bytes], {type:"image/png"}));
        const {width,height} = bitmap;
        const ctx = new OffscreenCanvas(width,height).getContext("2d");
        ctx.drawImage(bitmap,0,0);
        bitmap.close();
        return ctx.getImageData(0,0,width,height).data;
      }));
      return a.reduce((max, channel, i) => Math.max(max, Math.abs(channel - b[i])), 0);
    }, [actual.toString("base64"),reference.toString("base64")]);
    assert.ok(delta <= 2, label + " masks the backdrop at x=" + x + ", max channel delta " + delta);
  }
}
async function scenario(name, test, options = {}) {
  const base = join(root, name);
  const cwd = join(base, "工作区 Long-Project-Name-Example-Workspace-特别长的项目名");
  const agent = join(base, "agent");
  await mkdir(cwd,{recursive:true});
  await mkdir(agent);
  if (options.zero) await writeFile(join(agent,".fake-no-models"),"");
  await writeFile(join(cwd,"example.ts"),"const value = 3;");
  const service = await startPiWebServer({
    stateDir:join(base,"state"), preferredPort:0, strictPort:true, offline:true, writeStateFiles:false,
    agentDirOverride:agent, sessionDirOverride:join(base,"sessions"), piBin,
    onRequestRestart: async () => { throw new Error("Service controls are for layout checks only"); }
  });
  const context = await browser.newContext({viewport:{width:1512,height:850},deviceScaleFactor:options.dpr || 1,
    colorScheme:options.dark ? "dark" : "light", reducedMotion:"reduce", serviceWorkers:"block"});
  const page = await context.newPage();
  try {
    await context.route(/^https?:/, r => new URL(r.request().url()).origin === service.url ? r.continue() : r.abort());
    await page.route("**/api/magpie/status*", route => route.fulfill({json:{running:false,models:[]}}));
    await page.addInitScript(p => {
      if (p.blocked) {
        for (const k of ["localStorage","sessionStorage"]) {
          Object.defineProperty(window,k,{ get() { throw new DOMException("Storage disabled","SecurityError"); } });
        }
      }
      if (p.particles) {
        localStorage.setItem("pi-web-palette","prism");
        localStorage.setItem("pi-studio-appearance-details:v1",JSON.stringify({prismSnow:true}));
      }
      if (p.large) {
        localStorage.setItem("pi-web-sidebar-width:v1","400");
        localStorage.setItem("pi-web-workbench-width","760");
        localStorage.setItem("pi-web-language","en");
        document.addEventListener("DOMContentLoaded", () => { document.documentElement.style.fontSize="20px"; });
      }
    },options);
    page.on("pageerror", error => errors.push(error.message));
    page.setDefaultTimeout(12000);
    const {projectId} = service.runtimes.registerProject(cwd);
    if (options.previouslyCollapsed) {
      await page.addInitScript(id => {
        localStorage.setItem("pi-web-sidebar-expanded:v1", JSON.stringify({[id]:false}));
      }, projectId);
    }
    const {handoffCode} = service.auth.mintHandoff(projectId);
    await page.goto(service.url + "/#code=" + handoffCode);
    const editor = page.locator(".composer-editor");
    await editor.waitFor();
    await page.evaluate(() => document.fonts.ready);
    await test(page,editor,agent,service);
    assert.deepEqual(errors, []);
    console.log("PASS", name);
  } catch (error) {
    await capture(page,"failed-" + name);
    if (errors.length) console.error(errors);
    throw error;
  } finally {
    await context.close();
    await service.stop();
  }
}

try {
  browser = await chromium.launch({channel:existsSync(chromium.executablePath()) ? "chromium" : "chrome"});
  await scenario("quota-recovery", async page => {
    let retries = 0;
    await page.clock.install();
    await page.route("**/api/providers/quotas*", route => {
      if (!route.request().url().includes("refresh=1")) return; // Stall automatic reads.
      retries++;
      if (retries === 2) return route.fulfill({contentType:"application/json",body:"{"});
      const remainingPercent = retries === 1 ? 75 : 60;
      return route.fulfill({json:{
        fetchedAt:Date.now(), localOnly:[],
        live:[{providerId:"magpie",label:"Magpie",status:"ok",category:"live",windows:[{label:"Week",remainingPercent}]}],
        headerBadges:[{providerId:"magpie",label:"Magpie",windowLabel:"Week",remainingPercent}]
      }});
    });
    await page.reload();
    const pill = page.locator(".header-quota-pill");
    await pill.locator(".spin-icon").waitFor();
    await pill.click();
    const refresh = page.locator(".quota-pop-head button[aria-label='刷新额度']");
    assert.ok(await refresh.isDisabled());
    await page.clock.runFor(31000);
    await page.getByText("暂时无法读取额度，请检查连接后重试。").waitFor();
    assert.equal(await pill.locator(".spin-icon").count(), 0);
    assert.ok(await refresh.isEnabled());
    await refresh.click();
    await pill.getByText("Magpie 75%").waitFor();
    await refresh.click();
    await page.getByText("刷新失败，显示上次结果").waitFor();
    assert.match(await pill.innerText(), /Magpie 75%/);
    await refresh.click();
    await pill.getByText("Magpie 60%").waitFor();
    assert.equal(retries, 3);
  });

  await scenario("qoder-organization-quota", async page => {
    const card = {providerId:"magpie",label:"Magpie",plan:"Qoder Enterprise",category:"live",
      status:"unavailable",windows:[],qoderQuotaMissing:true};
    const window = {id:"qoder-orgResourcePackage",label:"组织资源包",remainingPercent:76,detail:"已用 240 / 1,000 Credits"};
    let available = true;
    await page.route("**/api/providers/quotas*", route => route.fulfill({json:{
      fetchedAt:Date.now(), localOnly:[],
      live:[available ? {...card,qoderCliReference:{window,stale:false}} : card],
      headerBadges:available ? [{providerId:"qoder-acp",label:"Qoder CLI",windowLabel:window.label,remainingPercent:76}] : []
    }}));
    await page.reload();
    const pill = page.locator(".header-quota-pill");
    await pill.getByText("Qoder CLI 76%").waitFor();
    await pill.click();
    const popup = page.locator(".quota-popover");
    await popup.getByText("组织资源包",{exact:true}).waitFor();
    assert.match(await popup.innerText(), /来自本机 Qoder CLI/);
    assert.match(await popup.innerText(), /240 \/ 1,000 Credits/);
    assert.equal(await popup.locator(".quota-win-item").count(), 1);
    available = false;
    await popup.getByRole("button",{name:"刷新额度"}).click();
    await popup.getByText(/暂未读到 Qoder 组织额度/).waitFor();
    assert.doesNotMatch(await popup.innerText(), /76%/);
    assert.doesNotMatch(await pill.innerText(), /76%/);
  });

  await scenario("usage-response-order", async page => {
    await page.clock.install();
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    let mode = "normal";
    await page.route("**/api/usage/analytics?*", async route => {
      const range = new URL(route.request().url()).searchParams.get("range");
      const calls = range === "7d" ? 7 : 30;
      if (mode === "hold" && calls === 7) await pending;
      if (mode === "broken") return route.fulfill({contentType:"application/json",body:"{"});
      if (mode === "stall") return;
      const totals = {calls,inputTokens:40*calls,cacheReadTokens:60*calls,outputTokens:10*calls,totalTokens:110*calls};
      await route.fulfill({json:{
        range, granularity:"day", generatedAt:Date.now(),
        summary:{...totals,cacheWriteTokens:0,sessions:1,cacheHitRate:60,totalCost:calls/10,timedCalls:0,unmeteredCalls:0},
        timeline:["First","Last"].map(label=>({...totals,label,key:label})),
        hourly:[], byModel:[], byProvider:[]
      }});
    });
    await page.goto(new URL("/settings/usage",page.url()).href);
    const refresh = page.locator(".usage-toolbar .btn-secondary");
    const calls = page.locator(".usage-kpi-value").nth(2);
    const error = page.locator(".usage-panel [role=alert]");
    await calls.filter({hasText:/^7$/}).waitFor();
    mode = "hold";
    const manual = page.waitForRequest("**/api/usage/analytics?range=7d");
    await refresh.click();
    await manual;
    await page.getByRole("tab",{name:"近 30 天"}).click();
    await calls.filter({hasText:/^30$/}).waitFor();
    release();
    const chart = page.locator(".usage-svg[role=slider]");
    await chart.focus();
    await chart.press("Home");
    await page.locator(".usage-hover-readout").filter({hasText:"First"}).waitFor();
    await chart.press("ArrowRight");
    await page.locator(".usage-hover-readout").filter({hasText:"Last"}).waitFor();
    assert.equal(await calls.innerText(),"30");
    mode = "broken";
    await refresh.click();
    await error.waitFor();
    assert.equal(await calls.innerText(),"30");
    await page.getByRole("tab",{name:"近 7 天"}).click();
    await error.waitFor();
    await calls.waitFor({state:"detached"});
    mode = "stall";
    const retry = page.waitForRequest("**/api/usage/analytics?range=7d");
    await error.getByRole("button").click();
    await retry;
    await page.clock.runFor(31000);
    await error.waitFor();
    assert.ok(await refresh.isEnabled());
    mode = "normal";
    await error.getByRole("button").click();
    await calls.filter({hasText:/^7$/}).waitFor();
  });

  await scenario("quota-history-range", async page => {
    await page.clock.install();
    let release;
    const delayed = new Promise(resolve => { release = resolve; });
    await page.route("**/api/usage/quota-history?*", async route => {
      const params = new URL(route.request().url()).searchParams;
      const days = Number(params.get("days"));
      if (params.has("refresh")) {
        if (days === 30) return;
        await delayed;
      }
      await route.fulfill({json:{
        days, generatedAt:Date.now(), sampleCount:1,
        providers:[{providerId:"magpie",label:"Fixture " + days,defaultWindowId:"week",windows:[{
          windowId:"week",windowLabel:"Week",todayConsumedPercent:0,periodConsumedPercent:0,
          resetCount:0,daily:[],samples:[]
        }]}]
      }});
    });
    await page.goto(new URL("/settings/usage",page.url()).href);
    await page.getByRole("tab",{name:"订阅额度消耗"}).click();
    const refresh = page.locator(".qburn-toolbar .btn-secondary");
    await page.getByText("Fixture 7").waitFor();
    const manual = page.waitForRequest("**/api/usage/quota-history?days=7&refresh=1");
    await refresh.click();
    await manual;
    await page.getByRole("tab",{name:"近 30 天"}).click();
    await page.getByText("Fixture 30").waitFor();
    release();
    await refresh.click();
    await page.clock.runFor(31000);
    await page.locator(".qburn-view [role=alert]").waitFor();
    assert.equal(await page.locator(".qburn-name").innerText(), "Fixture 30");
    assert.ok(await refresh.isEnabled());
  });

  await scenario("multiline-backdrop", async (page, editor) => {
    await resize(page,[1410,834]);
    await page.locator(".wg-appearance summary").click();
    await page.locator('.wg-theme-fx-card[data-theme-card="prism"]').click();
    const dock = page.locator(".composer-dock");
    const single = await dock.evaluate(el => el.clientHeight);
    await editor.click();
    for (const line of ["12312","123123","123123","123123"]) {
      await page.keyboard.insertText(line);
      await page.keyboard.press("Shift+Enter");
    }
    assert.ok(await dock.evaluate(el => el.clientHeight) > single + 40);
    await capture(page, "multiline-prism");
    await checkBackdrop(page, "prism");
    for (const mode of ["forge","aurora","sakura","prism"]) {
      await page.locator(`.wg-theme-fx-card[data-theme-card="${mode}"]`).click();
      await checkBackdrop(page, mode);
    }
    await editor.focus();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.insertText("一行");
    assert.equal(await dock.evaluate(el => el.clientHeight), single);
    await editor.evaluate(el => {
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", "\r\n第二行\r\n".repeat(24));
      el.dispatchEvent(new ClipboardEvent("paste", {bubbles:true, cancelable:true, clipboardData}));
    });
    await resize(page,[1024,576]);
    assert.ok(await editor.evaluate(el => el.scrollHeight > el.clientHeight));
    await checkBackdrop(page, "prism");
    await page.locator(".wg-skip-btn").click();
    assert.equal(await page.locator(".onboard-stage").count(),0);
    await page.locator(".empty-hero").waitFor();
    await checkBackdrop(page, "prism");
    assert.match(await editor.innerText(), /一行\s+第二行/);
  }, {zero:true, dark:true, dpr:2});
  await scenario("chat-local-images", async (page, editor, agent, service) => {
    const project = service.runtimes.getProjects()[0];
    const secondary = join(agent, "..", "secondary");
    await mkdir(secondary);
    service.runtimes.addFolderToProject(project.projectId, secondary);
    const temp = join(root, "temporary screenshot.png");
    const picture = join(secondary, "新版 #1.png");
    await writeFile(picture, await page.screenshot({clip:{x:0,y:0,width:81,height:43}}));
    await writeFile(join(project.cwd, "新版 #1.png"), await page.screenshot({clip:{x:0,y:0,width:32,height:32}}));
    await writeFile(temp, await page.screenshot({clip:{x:0,y:0,width:65,height:45}}));
    await page.reload();
    await editor.fill([
      "Images", "", "[新版改进工作台](" + pathToFileURL(picture).href + ")", "",
      "![相对路径](新版%20%231.png)", "", "[查看天管理](" + pathToFileURL(temp).href + ")"
    ].join("\n"));
    await page.locator(".composer-circle-btn.is-send").click();
    await page.locator(".composer-circle-btn.is-idle").waitFor();
    const answer = page.locator(".turn-assistant-wrap.chat-prose").last();
    const image = async (alt, width) => {
      const img = answer.locator('img[alt="' + alt + '"]');
      await img.scrollIntoViewIfNeeded();
      await img.evaluate(el => el.decode());
      assert.equal(await img.evaluate(el => el.naturalWidth), width);
    };
    await image("新版改进工作台",81);
    await image("相对路径",32);
    const save = answer.getByRole("button",{name:"查看并保存"});
    const savedImages = join(agent,".pi-studio-state","chat-images");
    page.once("dialog", dialog => dialog.dismiss());
    await save.click();
    assert.equal(existsSync(savedImages),false);
    page.once("dialog", dialog => dialog.accept());
    await save.click();
    await image("查看天管理",65);
    assert.ok(existsSync(savedImages));
    await rm(temp);
    await page.reload();
    await image("查看天管理",65);
  });

  await scenario("markdown-cjk", async (page, editor) => {
    const lines = ["**功能与稳定性：**修复了部分 Codex 日志显示问题。", "**发布校验：**四处版本号必须一致。"];
    await editor.fill([
      "请检查以下内容", "", ...lines.map(line => "- " + line), "", "\x60**示例：**保留星号\x60",
      "", "运行**\x60piw\x60**后，*提示：*成功。", "", "参考（https://example.org/wiki/A_(B)），然后继续。",
      "", "| 说明 |", "| --- |", "| AT&amp;T<br/>第二行 |",
      "", "> [!TIP]", "> 请看 [文档][guide]", "", "[guide]: https://example.org/guide", ""
    ].join("\n"));
    await page.locator(".composer-circle-btn.is-send").click();
    await page.locator(".composer-circle-btn.is-idle").waitFor();
    const answer = page.locator(".turn-answer").filter({hasText:"功能与稳定性"});
    const list = answer.locator("ul").filter({hasText:"功能与稳定性"});
    const check = async () => {
      await list.waitFor();
      assert.equal(await answer.locator("strong code").textContent(), "piw");
      assert.equal(await answer.locator("em").textContent(), "提示：");
      await answer.locator('a[href="https://example.org/wiki/A_(B)"]').waitFor({state:"attached"});
      await answer.locator('.md-callout a[href="https://example.org/guide"]').waitFor({state:"attached"});
      assert.equal(await answer.locator("td").innerText(), "AT&T\n第二行");
      assert.deepEqual(await list.locator("strong").allTextContents(), ["功能与稳定性：", "发布校验："]);
      assert.deepEqual(await list.locator("li").allTextContents(), lines.map(line => line.replaceAll("**", "")));
      assert.equal(await answer.locator(".md-inline-code").first().textContent(), "**示例：**保留星号");
    };
    await check();
    if (shots) await answer.screenshot({path:join(shots, "markdown-cjk.png")});
    await resize(page,[390,700]);
    await page.reload();
    await check();
    assert.ok(await list.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  }, {dark:true});
  await scenario("prompt-compaction", async (page, editor, agent) => {
    const gate = join(agent, ".fake-hold-compaction");
    const hint = page.locator(".composer-hint-banner").filter({hasText:"正在压缩上下文"});
    const prompts = [];
    page.on("request",request=>{
      if (new URL(request.url()).pathname.endsWith("/prompt")) prompts.push(request.method());
    });
    await writeFile(gate,"");
    await editor.fill("[COMPACT_BEFORE_ACK] first");
    await editor.press("Enter");
    await hint.waitFor();
    await page.locator(".header-live-status").filter({hasText:"正在压缩上下文"}).waitFor();
    await editor.click();
    await page.keyboard.insertText("下一条草稿");
    await editor.press("Enter");
    assert.equal(await editor.innerText(),"下一条草稿");
    assert.equal(await page.locator(".composer-circle-btn.is-send").count(),0);
    await rm(gate);
    await hint.waitFor({state:"hidden"});
    await page.locator(".composer-circle-btn.is-send").waitFor();
    assert.equal(await page.locator("[data-turn-id]").count(),1);
    assert.equal(await editor.innerText(),"下一条草稿");
    assert.deepEqual(prompts,["POST"]);

    // A real rejection must still return the draft and its original attachment.
    await editor.evaluate(el=>{
      const canvas=document.createElement("canvas");
      const bytes=Uint8Array.from(atob(canvas.toDataURL().split(",")[1]),c=>c.charCodeAt(0));
      const clipboardData=new DataTransfer();
      clipboardData.items.add(new File([bytes],"test.png",{type:"image/png"}));
      el.dispatchEvent(new ClipboardEvent("paste",{bubbles:true,cancelable:true,clipboardData}));
    });
    const attachment=page.locator(".composer-attachments .attachment-chip");
    await attachment.waitFor();
    const rejected="[COMPACT_BEFORE_ACK] [REJECT_PROMPT]";
    await editor.fill(rejected);
    await editor.press("Enter");
    await page.locator(".toast-message").filter({hasText:"fixture rejected"}).waitFor();
    await attachment.waitFor();
    assert.equal(await editor.innerText(),rejected);
    assert.equal(await attachment.count(),1);
    assert.deepEqual(prompts,["POST","POST"]);
  });
  await scenario("composer-focus", async (page, editor) => {
    const menu = page.getByRole("button", {name:"会话菜单",exact:true});
    const box = await editor.boundingBox();
    const clickText = () => page.mouse.click(box.x + box.width * 0.8, box.y + box.height / 2);
    const hasCaret = () => editor.evaluate(el => document.activeElement === el &&
      el.contains(getSelection().anchorNode) && el.contains(getSelection().focusNode));
    // The click arrives but the browser didn't focus the editing host on press.
    for (const type of ["pointerdown","mousedown"]) {
      await editor.fill("");
      await menu.focus();
      await editor.evaluate((el,type) => el.addEventListener(type, e=>e.preventDefault(), {once:true}), type);
      await clickText();
      assert.ok(await hasCaret(), type + " cancellation left the editor without a caret");
      await page.keyboard.insertText("继续输入");
      assert.equal(await editor.innerText(),"继续输入");
    }

    // Keep Escape and the following click in one frame, then run late callbacks.
    const now = new Date();
    await page.clock.install({time:now});
    await page.clock.pauseAt(new Date(+now + 1500));
    for (const trigger of [menu, page.locator(".perm-capsule-btn"), page.locator(".composer-add-btn")]) {
      await editor.fill("");
      await trigger.press("Enter");
      await page.clock.runFor(64);
      assert.equal(await trigger.getAttribute("aria-expanded"),"true");
      await page.keyboard.press("Escape");
      assert.equal(await trigger.getAttribute("aria-expanded"),"false");
      assert.ok(await trigger.evaluate(el => el === document.activeElement), "Escape restores the menu button");
      await clickText();
      assert.ok(await hasCaret());
      await page.clock.runFor(64);
      assert.ok(await hasCaret(), "A menu stole focus after the click");
      await page.keyboard.type("a");
      assert.equal(await editor.innerText(),"a");
    }
  }, {dark:true});
  await scenario("conversation-background", async (page, editor) => {
    await resize(page,[1411,836]);
    for (let i=1; i<=3; i++) {
      await editor.fill("第 " + i + " 轮\n" + "检查会话区和多行输入框之间的主题背景。\n".repeat(6));
      await page.locator(".composer-circle-btn.is-send").click();
      await page.locator(".composer-circle-btn.is-idle").waitFor();
    }
    await editor.click();
    for (const line of ["1","12","1231","123"]) {
      await page.keyboard.insertText(line);
      await page.keyboard.press("Shift+Enter");
    }
    const feed = page.locator(".feed-scroll");
    await feed.evaluate(el => { el.scrollTop=el.scrollHeight; });
    await resize(page,[1411,836]);
    assert.ok(await feed.evaluate(el => el.scrollHeight > el.clientHeight + 200));
    await capture(page,"conversation-seam");
    await checkFeedSeam(page, "Latest turn");
    await feed.hover();
    await page.mouse.wheel(0,-320);
    await page.locator(".scroll-latest-btn").waitFor();
    await checkFeedSeam(page, "History");
    const box = page.locator(".composer-box");
    const menu = page.getByRole("button", {name:"会话菜单",exact:true});
    await editor.fill("");
    const {width} = await box.boundingBox();
    for (const [x,y] of [[width/2,5],[5,22],[width-5,22],[width/2,48]]) {
      await menu.focus();
      await box.click({position:{x,y}});
      assert.ok(await editor.evaluate(el=>el===document.activeElement && el.contains(getSelection().anchorNode)),
        "Composer should receive a caret at " + x + "," + y);
      await page.keyboard.insertText("输入");
      assert.equal(await editor.innerText(),"输入");
      await editor.fill("");
    }
    await editor.fill("已有草稿");
    await menu.focus();
    await page.locator(".composer-left-tools").click({position:{
      x:(await page.locator(".composer-left-tools").boundingBox()).width-3,y:12
    }});
    await page.keyboard.insertText("继续");
    assert.equal(await editor.innerText(),"已有草稿继续");
    await editor.press("Home");
    await page.keyboard.insertText("开头");
    assert.equal(await editor.innerText(),"开头已有草稿继续");
    await page.locator(".composer-add-btn").click();
    await page.locator(".composer-add-menu").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".composer-add-menu").waitFor({state:"hidden"});
    await page.locator(".scroll-latest-btn").click();
    await page.locator(".scroll-latest-btn").waitFor({state:"hidden"});
    await checkFeedSeam(page, "Back to latest");
  }, {particles:true, dark:true, dpr:2});
  await scenario("particle-controls", async (page, editor) => {
    await editor.fill("先建立会话");
    await page.locator(".composer-circle-btn.is-send").click();
    await page.locator(".composer-circle-btn.is-idle").waitFor();
    await editor.fill("多行输入测试\n".repeat(12));
    await checkBackdrop(page, "prism");
    const chip = page.locator(".prism-snow-chip");
    for (const size of [[320,560],[390,700],[900,600],[1024,576],[1150,650],[1410,834]]) {
      await resize(page,size);
      await visible(page.locator(".composer-circle-btn.is-send"), "Send with particles " + size);
      await visible(page.locator(".picker-trigger-label"), "Model with particles " + size);
      if (await chip.isVisible()) {
        const gap = await chip.evaluate(el => el.getBoundingClientRect().left -
          document.querySelector(".composer-box").getBoundingClientRect().right);
        assert.ok(gap >= 0, "Particle control covers composer at " + size);
      }
    }
    await visible(chip,"Hide particles in wide layout");
    await chip.click();
    await chip.waitFor({state:"hidden"});
    assert.match(await editor.innerText(), /多行输入测试/);
  }, {particles:true, dark:true});
  await scenario("first-run",async page => {
    await page.locator(".wg-stage").waitFor();
    const connect = page.locator(".wg-choice-card");
    assert.equal(await connect.count(),3);
    assert.equal(await page.locator(".wg-appearance[open]").count(),0);
    await capture(page,"welcome-wide");
    for (const size of [[1512,850],[1280,640],[820,480],[320,500],[390,640]]) {
      await resize(page,size);
      await visible(connect.first(),"First connection " + size);
      assert.ok(await page.locator(".wg-stage").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    await capture(page,"first-run-390");
    const themeToggle=page.locator(".wg-appearance summary");
    await themeToggle.focus();
    await page.keyboard.press("Enter");
    const themes = page.locator(".wg-theme-std-card,.wg-theme-fx-card");
    assert.equal(await themes.count(),12);
    for (const i of [1,2,3,4,5,6,7,8,9,10,11,0]) {
      await themes.nth(i).click();
      await page.locator(".wg-stage button[aria-pressed='true'].is-active").first().waitFor();
      assert.equal(await themes.nth(i).getAttribute("aria-pressed"),"true");
      assert.ok(await page.locator(".wg-appearance").evaluate(el=>el.open));
    }
    await themeToggle.click();
    await page.getByText("API Key",{exact:true}).first().click();
    assert.equal(await page.locator(".wg-title:focus").count(),1);
    assert.equal(await page.locator(".feed-scroll").evaluate(el => el.scrollTop),0);
    await page.locator(".wg-apikey-box").waitFor();
    await page.locator(".wg-skip-btn").click();
    await page.locator(".wg-stage").waitFor({state:"hidden"});
    await page.locator(".empty-hero").waitFor();
    assert.equal(await page.locator(".onboard-stage").count(),0);
    await page.locator(".composer-connect-model-pill").click();
    await page.locator(".onboard-stage").waitFor();
    await page.locator(".feed-scroll").evaluate(el => { el.scrollTop = el.scrollHeight; });
    await page.locator(".composer-connect-model-pill").click();
    await visible(page.locator("#onboard-title"), "Connection heading");
    await page.locator(".onboard-skip-btn").click();
    await page.locator(".empty-hero").waitFor();
    await page.locator(".composer-connect-model-pill").click();
    await visible(page.locator("#onboard-title"), "Reopened connection heading");
    await resize(page,[1280,720]);
    await page.locator(".sidebar-settings-btn").click();
    await page.locator(".home-connection").filter({hasText:"连接第一个模型"}).waitFor();
    await page.locator(".home-connection .btn-primary").click();
    await page.locator('[data-panel="providers"] .cfg-panel-inner').waitFor();
  },{zero:true,dpr:2});
  await scenario("starter-actions",async (page,editor)=>{
    const actions=page.locator(".empty-actions");
    await actions.waitFor();
    await capture(page,"starter-wide");
    await editor.fill("保留草稿");
    await actions.getByText("审查变更",{exact:true}).click();
    await editor.filter({hasText:"未提交的改动"}).waitFor();
    assert.match(await editor.innerText(),/保留草稿/);
    await resize(page,[390,720]);
    await capture(page,"starter-small");
    assert.equal(await page.locator("[data-turn-id]").count(),0);
    assert.ok(await actions.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  },{dark:true});
  await scenario("project-session-reconnect", async (page, editor, agent, service) => {
    const [project] = service.runtimes.getProjects();
    const original = project.cwd;
    const other = join(agent, "..", "new-primary");
    await mkdir(other);
    service.runtimes.addFolderToProject(project.projectId, other);
    await page.reload();
    await editor.fill("Keep this conversation through a folder change");
    await page.locator(".composer-circle-btn.is-send").click();
    await page.locator(".composer-circle-btn.is-idle").waitFor();
    const group = page.locator(".tree-project-group:has(.tree-project-row.is-current)");
    await group.locator(".tree-session-row.is-current").waitFor();
    await group.locator(".tree-project-row").hover();
    await group.locator('.tree-project-row [aria-haspopup="menu"]').click();
    await page.getByText("管理项目目录", {exact:true}).click();
    await page.locator("#project-name-input").fill("Renamed");
    await page.getByText("保存名称",{exact:true}).click();
    await page.locator("#project-modal-title").filter({hasText:"Renamed"}).waitFor();
    const next = page.locator(".modal-folder-item").filter({hasText:"new-primary"});
    await next.getByText("设为默认").click();
    await next.getByText("默认主目录").waitFor();
    const remove = page.locator(".modal-folder-item:not(.is-default) button.danger");
    page.once("dialog", dialog => dialog.accept());
    await remove.click();
    await remove.waitFor({state:"detached"});
    await page.locator("dialog[open]").getByRole("button",{name:"关闭弹窗"}).click();
    const link = group.locator(".tree-session-item").filter({hasText:"重新关联"});
    await link.waitFor();
    await page.reload();
    await link.waitFor();
    page.once("dialog", dialog => dialog.dismiss());
    await link.click();
    assert.equal(service.runtimes.getProjects()[0].folders.length,1);
    page.once("dialog", dialog => dialog.accept());
    await link.click();
    await link.waitFor({state:"detached"});
    await page.locator(".tree-session-row.is-current").waitFor();
    const restored = service.runtimes.getProjects()[0];
    assert.equal(restored.name,"Renamed");
    assert.equal(restored.cwd,await realpath(other));
    assert.ok(restored.folders.some(f => f.path === original));
    assert.equal(service.runtimes.listSessionsForProject(restored.projectId).length,1);
  });
  await scenario("sidebar-hierarchy", async (page, editor) => {
    const group = page.locator(".tree-project-group:has(.tree-project-row.is-current)");
    const project = group.locator(".tree-project-main");
    const empty = group.locator(".tree-session-empty");
    await page.locator(".empty-actions").waitFor();
    await empty.waitFor({state:"hidden"});
    await project.click();
    await empty.filter({hasText:"尚无历史会话"}).waitFor();

    await editor.fill("检查侧栏会话标题的对齐与超长名称截断".repeat(3));
    await page.locator(".composer-circle-btn.is-send").click();
    await page.locator(".composer-circle-btn.is-idle").waitFor();
    const row = group.locator(".tree-session-row.is-current");
    await row.waitFor();
    const divider = page.locator(".sidebar-resizer");
    await divider.focus();
    await page.keyboard.press("Home");
    await resize(page,[1280,720]);
    assert.ok(await group.evaluate(el => {
      const box = selector => el.querySelector(selector).getBoundingClientRect();
      return Math.abs(box(".tree-project-name").left - box(".tree-session-title").left) < 1;
    }), "Project and session labels should align at minimum width");

    for (const [container, label, expected] of [
      [row,".tree-session-title","上次更新"],
      [group.locator(".tree-project-row"),".tree-project-name","会话数 1"]
    ]) {
      const trigger = container.locator('[aria-haspopup="menu"]');
      await trigger.focus();
      assert.ok(await container.evaluate((el, selector) =>
        el.querySelector(selector).getBoundingClientRect().right <=
        el.querySelector('[aria-haspopup="menu"]').getBoundingClientRect().left, label));
      await page.keyboard.press("Enter");
      const caption = container.locator(".action-menu-caption");
      await caption.filter({hasText:expected}).waitFor();
      await page.keyboard.press("Escape");
      await caption.waitFor({state:"hidden"});
    }
    await project.click();
    await row.waitFor({state:"hidden"});
    await page.reload();
    await page.locator(".tree-project-row.is-current .tree-project-main[aria-expanded=false]").waitFor();
    await project.click();
    await group.locator(".tree-session-row").first().waitFor();
  }, {previouslyCollapsed:true});
  await scenario("storage-disabled",async (page,editor) => {
    await editor.fill("Temporary draft");
    await page.locator("button[aria-controls=workspace-workbench]").first().click();
    await page.locator(".wb-pane-close").first().click();
    assert.equal(await editor.innerText(),"Temporary draft");
  },{blocked:true});
  await scenario("reading-space",async (page,editor) => {
    for (const size of [[390,700],[844,310]]) {
      await resize(page,size);
      await visible(page.locator(".empty-hero-title"),"Greeting " + size);
    }
    await resize(page,sizes[0]);
    for (const text of ["检查输入区交互和滚动位置","请保留附件并补充回归测试"]) {
      await editor.fill(text);
      await page.locator(".composer-circle-btn.is-send").click();
      await page.locator(".composer-circle-btn.is-idle").waitFor();
    }
    const ticks = page.locator(".conv-rail-tick");
    await ticks.nth(1).waitFor();
    assert.equal(await page.locator(".conv-rail-tick[tabindex='0']").count(),1);
    await ticks.nth(1).focus();
    await page.keyboard.press("ArrowUp");
    assert.equal(await ticks.first().evaluate(el => document.activeElement === el),true);
    await page.keyboard.press("End");
    assert.equal(await ticks.nth(1).evaluate(el => document.activeElement === el),true);
    await editor.fill("请保留草稿，分析浏览器窗口的可读空间。\n".repeat(18));
    for (const size of sizes) {
      await resize(page,size);
      const [width,height] = size;
      const m = await page.evaluate(() => ({
        feed:document.querySelector(".feed-scroll").clientHeight,
        label:document.querySelector(".picker-trigger-label").clientWidth,
        overflow:document.querySelector(".app-shell").scrollWidth - innerWidth
      }));
      assert.ok(m.feed >= height * .43 && m.label >= 40 && m.overflow <= 1, size + " " + JSON.stringify(m));
      await visible(page.locator(".composer-circle-btn.is-send"), "Send " + width);
      if (width === 844 || width === 1512) await capture(page, "chat-" + width);
    }
    assert.match(await editor.innerText(),/保留草稿/);
  },{dpr:2});
  await scenario("settings-navigation", async (page,editor) => {
    await editor.fill("保留草稿");
    await page.getByRole("button",{name:"新增项目",exact:true}).click();
    const projectActions = page.locator("dialog[open] .modal-footer-right");
    await projectActions.waitFor();
    const heights = await projectActions.locator("button").evaluateAll(buttons => buttons.map(b => b.offsetHeight));
    assert.equal(heights.length,2);
    assert.equal(heights[0],heights[1]);
    await projectActions.getByRole("button",{name:"取消"}).click();
    await page.locator(".sidebar-settings-btn").click();
    await page.locator(".settings-home").waitFor();
    const choose = page.locator(".home-connection .btn-primary");
    await choose.filter({hasText:"选择默认模型"}).waitFor();
    await choose.click();
    const found = page.locator('[data-found="true"]');
    await found.filter({hasText:"新会话默认模型"}).waitFor();
    await page.locator(".cfg-nav-btn").first().click();
    const themes = page.locator(".theme-option");
    assert.equal(await themes.count(),12);
    await themes.nth(7).click();
    assert.ok(await themes.nth(7).locator("input").isChecked());
    const stepper = page.locator(".home-stepper button");
    const original = await stepper.nth(1).innerText();
    await stepper.nth(2).click();
    assert.notEqual(await stepper.nth(1).innerText(),original);
    await stepper.nth(1).click();
    assert.equal(await stepper.nth(1).innerText(),original);
    await page.locator(".settings-about").click();
    await visible(page.locator(".settings-help"),"Page help");
    await page.keyboard.press("/");
    const search = page.locator(".cfg-nav-search input");
    await page.locator(".cfg-nav-search input:focus").waitFor();
    await search.fill("行高");
    await search.press("ArrowDown");
    await page.locator(".cfg-result:focus").press("Enter");
    await visible(found.filter({hasText:"正文行高"}),"Line spacing");
    await search.fill("retry.maxRetries");
    await search.press("Enter");
    await visible(page.locator('details.cfg-fold[open] [data-found="true"]').filter({hasText:"最大重试次数"}),"Retries");
    await search.fill("找不到的设置");
    await page.locator(".cfg-nav-groups .wb-empty-note").waitFor();
    await search.press("Escape");
    assert.equal(await search.inputValue(),"");
    await resize(page,[390,725]);
    await page.locator(".cfg-category-chooser").click();
    await page.locator(".cfg-nav-btn").filter({hasText:"外观与排版"}).click();
    await page.locator(".preview-toggle").click();
    await visible(page.locator(".appearance-preview-toolbar"),"Preview toolbar");
    await page.locator(".preview-toggle").click();
    assert.equal(await page.locator(".appearance-preview-toolbar").isVisible(),false);
    await page.locator(".cfg-back-btn").click();
    await editor.waitFor();
    assert.equal(await editor.innerText(),"保留草稿");
  });
  await scenario("appearance-profiles", async page => {
    await page.goto(new URL("/settings/appearance",page.url()).href);
    const tab = page.locator(".settings-tabs button").last();
    await tab.click();
    const presets = page.locator(".appearance-profile-button[aria-pressed]");
    const undo = page.getByRole("button",{name:"撤销外观变更"});
    const active = () => page.locator('.appearance-profile-button[aria-pressed="true"]').allTextContents();
    assert.ok(await undo.isDisabled());
    await presets.nth(1).click();
    await presets.nth(2).click();
    assert.deepEqual(await active(),["代码审查","高对比"]);
    await undo.click();
    assert.deepEqual(await active(),["代码审查"]);
    await undo.click();
    assert.deepEqual(await active(),[]);
    assert.ok(await undo.isDisabled());
    await presets.first().press("Space");
    await presets.first().press("Space");
    assert.deepEqual(await active(),[]);
    await presets.nth(1).click();
    await presets.nth(2).click();
    await page.reload();
    await tab.click();
    assert.deepEqual(await active(),["代码审查","高对比"]);
    await presets.nth(1).click();
    assert.deepEqual(await active(),["高对比"]);
    await page.locator(".settings-tabs button").nth(1).click();
    const size = page.getByRole("spinbutton",{name:"内容字号"});
    await size.fill("21");
    await size.press("Enter");
    await tab.click();
    await presets.nth(2).click();
    assert.deepEqual(await active(),[]);
    await page.locator(".settings-tabs button").nth(1).click();
    assert.equal(await size.inputValue(),"21");
  }, {dark:true});
  await scenario("context-files-split-scroll", async (page, _editor, agent) => {
    const longDoc = Array.from({length: 120}, (_, i) => `## Section ${i + 1}\n\nLine ${i + 1} rule content for isolated viewport scrolling verification.`).join("\n\n");
    await writeFile(join(agent, "AGENTS.md"), longDoc);
    await resize(page, [1280, 800]);
    await page.goto(new URL("/settings/context", page.url()).href);
    const chain = page.locator(".cfg-chain");
    const textarea = page.locator(".cfg-editor-textarea");
    await chain.waitFor();
    await textarea.waitFor();

    // Desktop context panel must bound height to viewport so outer page does not scroll.
    const outerOverflow = await page.locator(".cfg-scroll-body").evaluate(el => el.scrollHeight - el.clientHeight);
    assert.ok(outerOverflow <= 2, `Expected outer .cfg-scroll-body not to scroll, overflow=${outerOverflow}px`);

    const headTopBefore = await page.locator(".cfg-editor-head").evaluate(el => el.getBoundingClientRect().top);
    const chainTopBefore = await chain.evaluate(el => el.getBoundingClientRect().top);
    const editScroll = await textarea.evaluate(el => {
      const scrollable = el.scrollHeight > el.clientHeight + 40;
      el.scrollTop = 300;
      return { scrollable, top: el.scrollTop };
    });
    assert.ok(editScroll.scrollable && editScroll.top > 100, "Edit textarea should scroll internally");
    assert.equal(await page.locator(".cfg-editor-head").evaluate(el => el.getBoundingClientRect().top), headTopBefore);
    assert.equal(await chain.evaluate(el => el.getBoundingClientRect().top), chainTopBefore);

    // Preview mode must also scroll strictly inside .cfg-md-preview with header and file chain pinned.
    await page.getByRole("button", { name: "预览", exact: true }).click();
    const preview = page.locator(".cfg-editor-body .cfg-md-preview");
    await preview.waitFor();
    const outerOverflowPreview = await page.locator(".cfg-scroll-body").evaluate(el => el.scrollHeight - el.clientHeight);
    assert.ok(outerOverflowPreview <= 2, `Expected no outer scroll in preview, overflow=${outerOverflowPreview}px`);
    const previewScroll = await preview.evaluate(el => {
      const scrollable = el.scrollHeight > el.clientHeight + 40;
      el.scrollTop = 320;
      return { scrollable, top: el.scrollTop };
    });
    assert.ok(previewScroll.scrollable && previewScroll.top > 100, "Preview viewport should scroll internally");
    assert.equal(await page.locator(".cfg-editor-head").evaluate(el => el.getBoundingClientRect().top), headTopBefore);
    assert.equal(await chain.evaluate(el => el.getBoundingClientRect().top), chainTopBefore);

    // Unsaved draft protection when switching files in the left chain.
    await page.getByRole("button", { name: "编辑", exact: true }).click();
    await textarea.fill("unsaved draft change");
    const items = page.locator(".cfg-chain-item");
    assert.ok((await items.count()) >= 2, "Expected multiple entries in context file chain");
    await items.nth(1).click();
    const dialog = page.locator("dialog[open]");
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "留在当前文件" }).click();
    await dialog.waitFor({ state: "hidden" });
    assert.equal(await textarea.inputValue(), "unsaved draft change");
    await items.nth(1).click();
    await dialog.waitFor();
    await dialog.getByRole("button", { name: "放弃更改并切换" }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.locator('.cfg-chain-item[aria-selected="true"]').first().waitFor();
    assert.equal(await items.nth(1).getAttribute("aria-selected"), "true");
  }, { dark: true });
  await scenario("settings",async page => {
    const origin = new URL(page.url()).origin;
    const panels = ["general","appearance","agents","models","providers","usage","core","mcp","context","custom",
      "memory","computer-use","service","images","trust","packages","skills","prompts","tui"];
    const overflow = [];
    for (const panel of panels) {
      await page.goto(origin + "/settings/" + panel);
      await page.locator(".cfg-header-title").first().waitFor();
      await page.locator(".cfg-panel-inner").first().waitFor();
      for (const size of [[1280,650],[900,580],[760,610],[540,500],[390,700],[320,560]]) {
        await resize(page,size);
        if (panel === "appearance") {
          for (const tab of await page.locator(".settings-tabs button").all()) {
            await tab.click();
            const tooWide = await page.locator(".cfg-scroll-body").evaluate(el => el.scrollWidth > el.clientWidth+1);
            if (tooWide) overflow.push({panel,size,tab:await tab.innerText()});
          }
        }
        const badRows = await page.evaluate(() => {
          const groups = document.querySelectorAll(".cfg-service-actions,.cfg-toolbar,.cfg-banner-actions,.cfg-row-actions,.cfg-section-actions,.memory-empty-actions");
          return [...groups].filter(group => {
            const actions = [...group.querySelectorAll(':scope > button[class*="btn-"]')]
              .filter(b => b.clientWidth && b.textContent.trim());
            return actions.some(a => actions.some(b => Math.abs(a.offsetTop - b.offsetTop) < 8 && a.offsetHeight !== b.offsetHeight));
          }).map(group => group.className);
        });
        assert.deepEqual(badRows,[],panel + " action rows " + size);
        if (panel === "service") {
          const dims = await page.locator(".cfg-service-actions > button").evaluateAll(buttons =>
            buttons.map(b => [b.offsetHeight, getComputedStyle(b).borderRadius]));
          assert.equal(dims.length,3);
          assert.equal(new Set(dims.map(d => d.join())).size,1);
        }
        const clipped = await page.evaluate(() =>
          [...document.querySelectorAll(".cfg-scroll-body,.cfg-main-col,.cfg-header,.cfg-panel-inner")]
            .filter(el => el.scrollWidth > el.clientWidth+1).map(el => el.className));
        if (clipped.length) {
          overflow.push({panel,size,clipped});
          if (size[0] === 320) await capture(page,"overflow-" + panel);
        }
        if (panel === "agents" && size[0] === 320) await capture(page, "roles-320");
      }
    }
    assert.deepEqual(overflow,[]);
  },{dark:true, large:true});
  await scenario("large-type",async page => {
    await page.locator("button[aria-controls=workspace-workbench]").first().click();
    const close = page.locator(".wb-pane-close").first();
    await close.waitFor();
    for (const size of [[1536,760],[1280,650],[1229,650],[1228,650],[1101,620],[1100,620]]) {
      await resize(page,size);
      await visible(close, "Workbench close " + size);
      assert.ok(await page.locator(".app-shell").evaluate(el => el.scrollWidth <= innerWidth + 1));
    }
    await page.keyboard.press("Escape");
    await close.waitFor({state:"hidden"});
    await resize(page,[1280,680]);
    await page.locator("button[aria-controls=workspace-workbench]").first().click();
    await close.waitFor();
    const handle = page.locator(".workbench-resizer");
    const rect = await handle.boundingBox();
    await page.mouse.move(rect.x + 2, rect.y + 100);
    await page.mouse.down();
    await page.mouse.move(100,rect.y+100,{steps:5});
    await resize(page,[1280,680]);
    await visible(close,"Workbench close while dragging");
    await page.mouse.up();
    await handle.focus();
    await page.keyboard.press("Home");
    await page.locator(".workbench-resizer[aria-valuenow='320']").waitFor();
    await page.keyboard.press("End");
    await page.locator(".workbench-resizer[aria-valuenow='507']").waitFor();
    await visible(close,"Workbench maximum");
    const sidebar = page.locator(".sidebar-resizer");
    await sidebar.focus();
    await page.keyboard.press("ArrowRight");
    await page.locator(".sidebar-resizer[aria-valuenow='224']").waitFor();
    await visible(close,"Both separators remain adjustable");
    await capture(page,"large-type");
  },{large:true,dark:true,dpr:1.25});
  await scenario("theme-popover-and-composer-hit-targets", async page => {
    await resize(page, [1440, 900]);
    // 1) ThemeQuickPopover outside <dialog> avoids Chromium fullscreen Top-Layer bottom-clipping and switches Jade -> Sakura cleanly
    await page.locator(".sidebar-prism-btn").hover();
    await page.waitForTimeout(320);
    await page.locator(".sidebar-prism-btn").click();
    const pop = page.locator(".theme-quick-popover");
    await pop.waitFor();
    const popMeta = await pop.evaluate(el => ({
      hasPopoverAttr: el.hasAttribute("popover"),
      topStyle: el.style.top,
      bottomStyle: el.style.bottom
    }));
    assert.equal(popMeta.hasPopoverAttr, false, "non-dialog FloatingPopover should not enter Top Layer");
    assert.ok(popMeta.topStyle.endsWith("px") && popMeta.bottomStyle === "auto", "upward popover uses explicit top coordinates");
    await page.locator('[data-theme-card="sakura"]').click();
    await page.waitForFunction(() => document.documentElement.dataset.palette === "sakura");
    const sakuraFavicon = await page.evaluate(() => document.querySelector('link[rel="icon"]')?.getAttribute("href") || "");
    assert.ok(decodeURIComponent(sakuraFavicon).includes("#2B1220"), "favicon switches to Concept C Sakura palette");
    await page.keyboard.press("Escape");
    await pop.waitFor({ state: "hidden" });

    // 2) Composer editor owns full upper box padding and places caret cleanly when clicking above/on/just-below characters
    const ed = page.locator(".composer-editor");
    await ed.click();
    await page.keyboard.type("请帮我检查这个输入框的点击区域");
    const targetChar = await page.evaluate(() => {
      const el = document.querySelector(".composer-editor");
      const tn = el.firstChild;
      const range = document.createRange();
      range.setStart(tn, 6);
      range.setEnd(tn, 7);
      const r = range.getBoundingClientRect();
      return { x: r.left + r.width / 2, top: r.top, mid: (r.top + r.bottom) / 2, bottom: r.bottom };
    });
    // Click directly on character 6
    await page.mouse.click(targetChar.x, targetChar.mid);
    let offset = await page.evaluate(() => getSelection()?.anchorOffset ?? -1);
    assert.ok(offset >= 6 && offset <= 7, `direct click on char 6 gave offset ${offset}`);
    // Click in top padding right above character 6
    await page.mouse.click(targetChar.x, targetChar.top - 6);
    offset = await page.evaluate(() => getSelection()?.anchorOffset ?? -1);
    assert.ok(offset >= 6 && offset <= 7, `top-padding click above char 6 gave offset ${offset}`);
    // Click in slight bottom margin directly below character 6
    await page.mouse.click(targetChar.x, targetChar.bottom + 6);
    offset = await page.evaluate(() => getSelection()?.anchorOffset ?? -1);
    assert.ok(offset >= 6 && offset <= 7, `bottom-margin click below char 6 gave offset ${offset}`);
  });
} finally {
  await browser?.close();
  await rm(root,{recursive:true,force:true});
}
