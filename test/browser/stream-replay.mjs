// node test/browser/stream-replay.mjs [other-checkout/dist]. Local mock frames, never a model benchmark.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
import { setTimeout as wait } from "node:timers/promises";
const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const dist = resolve(process.argv[2] ?? "dist");
const { startPiWebServer } = await import(pathToFileURL(join(dist, "daemon.js")).href);
const root = await realpath(await mkdtemp(join(tmpdir(), "pi-stream-replay-")));
const piBin = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
let daemon, browser;
try {
  const cwd = join(root, "sample");
  await mkdir(cwd);
  daemon = await startPiWebServer({
    preferredPort: 0, strictPort: true, offline: true, writeStateFiles: false,
    agentDirOverride: join(root,"agent"), sessionDirOverride: join(root,"sessions"), piBin
  });
  const origin = daemon.url;
  const {projectId} = daemon.runtimes.registerProject(cwd);
  browser = await chromium.launch({channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome"});
  const context = await browser.newContext({ viewport:{width:1440,height:900},serviceWorkers:"block" });
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(()=> {
    localStorage.setItem("pi-studio:welcome-guide:v1",JSON.stringify({completed:true,activeStep:7,steps:{}}));
  });
  const stress = process.env.PI_STUDIO_LARGE_HISTORY === "1";
  for (const count of stress ? [1000] : [10,100,500]) {
    const page = await context.newPage();
    const errors = [];
    if (stress) await page.addInitScript(() => {
      const original = JSON.parse;
      JSON.parse = function(data,...args) {
        if (typeof data !== "string" || data.length < 50_000_000) return original(data,...args);
        const start = performance.now();
        const value = original(data,...args);
        window.largeParse = {ms:Math.round(performance.now()-start), end:performance.now()};
        return value;
      };
    });
    page.on("pageerror", e=>errors.push(e.message));
    page.setDefaultTimeout(stress ? 45000 : 10000);
    let stream, seq, sessionKey;
    const paragraph = "Draft **case** · 复测切换会话的行为，保留附件与输入。\n\n";
    await page.routeWebSocket(url=>url.pathname==="/ws" && url.searchParams.get("sessionKey")?.startsWith(projectId+":"), socket=>{
      const server = socket.connectToServer();
      server.onMessage(raw=>{
        const frame = JSON.parse(raw.toString());
        if (frame.type !== "snapshot" || stream) return;
        stream = socket;
        const snapshot = frame.snapshot;
        sessionKey=snapshot.sessionKey;
        seq=snapshot.seq+1;
        snapshot.seq=seq;
        snapshot.isStreaming=true;
        snapshot.statusLabel="运行中";
        snapshot.turns = Array.from({length:count}, (_,i)=>({
          id:"replay-"+i, userMessage:{text:"Review "+i,timestamp:1700000000000+i},
          startedAt:1700000000000+i, status:i===count-1?"running":"completed",
          assistantText:i===count-1 ? paragraph.repeat(120) : stress ? "History ".repeat(6554) : paragraph.repeat(2), thinkingBlocks:[],toolCalls:[],
          summaryLabel:"",liveStatusText:"",stats:{toolCallCount:0,toolErrorCount:0,thinkingBlockCount:0}
        }));
        const payload = JSON.stringify(frame);
        console.log(JSON.stringify({turns: count, snapshotBytes: Buffer.byteLength(payload)}));
        socket.send(payload);
      });
    });
    const {handoffCode}=daemon.auth.mintHandoff(projectId);
    const started = performance.now();
    await page.goto(origin+"/#code="+handoffCode);
    const last=page.locator('[data-turn-id="replay-'+(count-1)+'"]');
    await last.waitFor();
    const editor=page.locator('.composer-editor[contenteditable="plaintext-only"]').first();
    await editor.focus();
    await page.keyboard.insertText("z");
    assert.equal((await editor.innerText()).trim(), "z");
    console.log(JSON.stringify({turns:count, firstInputMs:Math.round(performance.now()-started)}));
    if (stress) console.log(JSON.stringify(await page.evaluate(()=>({
      parseMs:window.largeParse?.ms, afterParseMs:Math.round(performance.now()-window.largeParse.end),
      placeholders:document.querySelectorAll("[data-deferred-turn]").length
    }))));
    if (count >= 100 && !process.argv[2]) {
      assert.ok(await page.locator("[data-deferred-turn]").count() > count/2, "Hydrate only visible history after an empty first frame");
    }
    await editor.fill("");
    await page.evaluate(async()=>{
      await document.fonts.ready;
      window.frameTimes=[];
      document.addEventListener("input",()=>{
        const start=performance.now();
        requestAnimationFrame(()=>requestAnimationFrame(()=>window.frameTimes.push(performance.now()-start)));
      });
    });
    const send=delta=>stream.send(JSON.stringify({type:"turn_delta",sessionKey,turnId:"replay-"+(count-1),seq:++seq,field:"assistantText",delta}));
    for (let i=0;i<100;i++){
      send(paragraph);
      await page.keyboard.insertText("x");
      await wait(14);
    }
    send("REPLAY_DONE");
    await last.getByText("REPLAY_DONE",{exact:false}).first().waitFor();
    await page.waitForFunction(()=>window.frameTimes.length===100);
    const frames = await page.evaluate(()=>window.frameTimes.sort((a,b)=>a-b));
    assert.equal((await editor.innerText()).trim(),"x".repeat(100));
    assert.deepEqual(errors,[]);
    console.log(JSON.stringify({turns:count,inputs:frames.length,medianMs:+frames[49].toFixed(1),p95Ms:+frames[94].toFixed(1)}));
    const menu = page.getByRole("button", {name:"会话菜单",exact:true});
    const find = page.locator(".conversation-find input");
    const openFind = async () => {
      await menu.click();
      await page.getByRole("menuitem", {name:"查找当前会话"}).click();
      await find.waitFor();
      assert.ok(await find.evaluate(el=>document.activeElement===el));
    };
    const deferred = page.locator("[data-deferred-turn]");
    if (count >= 100) {
      // Measure key-to-preview work separately from waiting for the next animation frame.
      const result = await page.evaluate(async () => {
        const ticks = [...document.querySelectorAll(".conv-rail-tick")];
        const samples = [];
        const run = index => new Promise((resolve, reject) => {
          const tick = ticks[index];
          const start = performance.now();
          const timer = setTimeout(() => { observer.disconnect(); reject(new Error("Preview timeout")); }, 2000);
          const observer = new MutationObserver(() => {
            if (document.querySelector(".conv-rail-card-idx")?.textContent !== "#" + (index + 1)) return;
            samples.push(performance.now() - start);
            observer.disconnect();
            clearTimeout(timer);
            resolve();
          });
          observer.observe(document.querySelector(".conv-rail"), {subtree:true, childList:true, characterData:true});
          tick.focus({preventScroll:true});
        });
        for (let i = 0; i < 60; i++) await run(ticks.length - 1 - i % 18);
        samples.sort((a,b) => a-b);
        return {focuses:samples.length, medianMs:+samples[29].toFixed(2), p95Ms:+samples[56].toFixed(2)};
      });
      console.log(JSON.stringify({turns:count, preview:result}));
      const navigation = await page.evaluate(() => {
        let measured = 0;
        const rect = Element.prototype.getBoundingClientRect;
        Element.prototype.getBoundingClientRect = function() {
          if (this.hasAttribute("data-turn-id")) measured++;
          return rect.call(this);
        };
        try {
          const event = new KeyboardEvent("keydown", {key:"ArrowUp",altKey:true,bubbles:true,cancelable:true});
          const start = performance.now();
          document.body.dispatchEvent(event);
          return {measured, handled:event.defaultPrevented, ms:+(performance.now()-start).toFixed(2)};
        } finally {
          Element.prototype.getBoundingClientRect = rect;
        }
      });
      console.log(JSON.stringify({turns:count,navigation}));
      assert.ok(navigation.handled);
      assert.ok(navigation.measured <= Math.ceil(Math.log2(count))+2, "Avoid measuring every turn");
      const mid = Math.floor(count/2);
      await page.locator(".conv-rail-tick").nth(mid).evaluate(el=>el.click());
      const target = page.locator('[data-turn-id="replay-'+mid+'"]:not([data-deferred-turn])');
      await target.waitFor();
      await page.waitForFunction(index => {
        const top = document.querySelector('[data-turn-id="replay-'+index+'"]').getBoundingClientRect().top;
        const feed = document.querySelector(".feed-scroll").getBoundingClientRect();
        return top >= feed.top-30 && top < feed.bottom;
      },mid);
      assert.equal((await editor.innerText()).trim(),"x".repeat(100));
      await editor.focus();
      const beforeFind = await deferred.count();
      await openFind();
      assert.ok(await deferred.count() > 0, "Opening search must not render the entire transcript");
      await find.fill("review 1");
      await page.locator(".conversation-find [role=status]").filter({hasText:/1\/\d+/}).waitFor();
      await find.press("Enter");
      await page.locator(".conversation-find [role=status]").filter({hasText:/2\/\d+/}).waitFor();
      await find.press("Shift+Enter");
      await page.locator(".conversation-find [role=status]").filter({hasText:/1\/\d+/}).waitFor();
      const status = page.locator(".conversation-find [role=status]");
      const total = Number((await status.innerText()).split("/")[1]);
      assert.ok(total > 2);
      await page.getByRole("button", {name:"上一个匹配轮次"}).press("Enter");
      assert.equal(await status.innerText(), total + "/" + total, "Enter activates the focused Previous button");
      await page.getByRole("button", {name:"下一个匹配轮次"}).press("Enter");
      assert.equal(await status.innerText(), "1/" + total);
      await find.fill("a[missing](");
      await page.locator(".conversation-find [role=status]").filter({hasText:/^0$/}).waitFor();
      await find.fill("REPLAY_DONE");
      await page.locator(".conversation-find small").filter({hasText:"REPLAY_DONE"}).waitFor();
      await find.fill("review 2");
      await page.locator(".conversation-find small").filter({hasText:"Review 2"}).waitFor();
      await page.waitForFunction(()=>CSS.highlights?.has("pi-chat-match"));
      if (process.env.PI_STUDIO_TEST_SHOTS && count === 500) {
        await page.screenshot({path:join(process.env.PI_STUDIO_TEST_SHOTS,"conversation-find.png")});
      }
      if (count === 500) await page.getByRole("button",{name:"关闭查找"}).press("Enter");
      else await find.press("Escape");
      await find.waitFor({state:"hidden"});
      assert.ok(await menu.evaluate(el=>document.activeElement===el));
      const afterFind = await deferred.count();
      console.log(JSON.stringify({turns:count,beforeFind,afterFind}));
      assert.ok(afterFind > 0 && beforeFind - afterFind < 60, "Finding a few turns must not expand distant history");
      assert.equal((await editor.innerText()).trim(),"x".repeat(100));
    }
    if (!stress) {
      await editor.focus();
      // Headless Chromium doesn't show browser chrome. Verify that the first
      // keystroke reaches the browser uncancelled, with all loaded turns rendered.
      await page.evaluate(() => {
        window.addEventListener("keydown", e => {
          if (e.key === "f") window.nativeFind = {
            prevented: e.defaultPrevented,
            deferred: document.querySelectorAll("[data-deferred-turn]").length
          };
        });
      });
      await page.keyboard.press(count === 100 ? "Meta+f" : "Control+f");
      assert.deepEqual(await page.evaluate(()=>window.nativeFind), {prevented:false,deferred:0});
      assert.equal(await find.count(),0);
      await openFind();
      await find.fill("Review 0");
      await page.locator(".conversation-find [role=status]").filter({hasText:"1/1"}).waitFor();
      await openFind();
      assert.equal(await find.inputValue(),"Review 0");
      await find.press("Escape");
      await find.waitFor({state:"hidden"});
      assert.ok(await menu.evaluate(el=>document.activeElement===el));
      assert.equal((await editor.innerText()).trim(),"x".repeat(100));
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
} finally {
  await browser?.close();
  await daemon?.stop();
  await rm(root,{recursive:true,force:true});
}
