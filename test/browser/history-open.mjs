// node test/browser/history-open.mjs [baseline/dist]. Real HTTP + WS, synthetic history, no browser socket interception.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import assert from "node:assert/strict";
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
  const runtime = await daemon.runtimes.openProjectDefaultSession(projectId);
  const original = runtime.getSnapshot.bind(runtime);
  const count = 1000;
  const turns = Array.from({length:count}, (_,i)=>({
    id:"history-"+i, userMessage:{text:"Review "+i,timestamp:1700000000000+i},
    startedAt:1700000000000+i, status:"completed", assistantText:i>=count-6?"Latest "+i:"History ".repeat(6554)+i,
    thinkingBlocks:[],toolCalls:[],summaryLabel:"",liveStatusText:"",
    stats:{toolCallCount:0,toolErrorCount:0,thinkingBlockCount:0}
  }));
  runtime.getSnapshot = () => ({...original(),turns});
  daemon.runtimes.openProjectDefaultSession = async () => runtime;
  for (let trial=0;trial<5;trial++) {
    const page=await context.newPage();
    if (!trial) await page.addInitScript(() => {
      window.historyFrames=[];
      window.WebSocket=class extends WebSocket {
        constructor(...args) {
          super(...args);
          const key = new URL(this.url).searchParams.get("sessionKey");
          if (!key || key==="__global__") return;
          window.historySocket=this;
          this.addEventListener("message",event=>window.historyFrames.push(event.data.length));
        }
      };
    });
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    page.setDefaultTimeout(20000);
    const {handoffCode}=daemon.auth.mintHandoff(projectId);
    const start=performance.now();
    await page.goto(origin+"/#code="+handoffCode);
    await page.locator('[data-turn-id="history-999"]').waitFor();
    const editor=page.locator('.composer-editor[contenteditable="plaintext-only"]').first();
    await editor.focus();
    await page.keyboard.insertText("draft");
    const firstInputMs=Math.round(performance.now()-start);
    await page.locator('[data-turn-id="history-0"]').waitFor({state:"attached"});
    const historyMs=Math.round(performance.now()-start);
    const httpBytes=await page.evaluate(()=>performance.getEntriesByType("resource").find(r=>r.name.endsWith("/open"))?.decodedBodySize);
    const deferred=await page.locator("[data-deferred-turn]").count();
    console.log(JSON.stringify({trial,httpBytes,firstInputMs,historyMs,deferred}));
    assert.ok(deferred>900);
    assert.ok(httpBytes>0);
    if (!process.argv[2]) {
      assert.ok(httpBytes<100000);
      assert.ok(await page.evaluate(()=>performance.getEntriesByType("resource")
        .some(r=>r.name.endsWith("/snapshot") && r.decodedBodySize>50000000)));
    }
    assert.equal((await editor.innerText()).trim(),"draft");
    await page.locator(".conv-rail-tick").nth(500).evaluate(el=>el.click());
    await page.locator('[data-turn-id="history-500"]:not([data-deferred-turn])').waitFor();
    assert.ok((await page.locator('[data-turn-id="history-500"]').innerText()).includes("History 500"));
    if (trial===0) {
      for (const changed of [false,true]) {
        if (changed) {
          const previous = original();
          const next = turns.map((turn,i) => i===999 ? {...turn,assistantText:"Reconnected answer"} : turn);
          runtime.getSnapshot=()=>({...previous,turns:next,seq:previous.seq+1,
            historyVersion:"changed."+(previous.seq+1)});
        }
        await page.evaluate(()=>{
          performance.clearResourceTimings();
          window.historyFrames=[];
          window.oldSocket=window.historySocket;
          window.historySocket.close();
        });
        await page.waitForFunction(()=>window.historySocket!==window.oldSocket && window.historyFrames.length &&
          (window.historyFrames.some(n=>n>50000000) ||
            performance.getEntriesByType("resource").filter(r=>r.name.endsWith("/snapshot")).length>=2));
        if (changed) await page.locator('[data-turn-id="history-999"]').getByText("Reconnected answer").first().waitFor();
        const metrics=await page.evaluate(()=>({
          http:performance.getEntriesByType("resource").filter(r=>r.name.endsWith("/snapshot")).map(r=>r.decodedBodySize),
          largestFrame:Math.max(...window.historyFrames)
        }));
        console.log(JSON.stringify({reconnect:true,changed,...metrics}));
        if (!process.argv[2]) {
          assert.ok(metrics.largestFrame<100000);
          assert.ok(metrics.http.every(n=>n>0));
          assert.equal(metrics.http.filter(n=>n>50000000).length,changed?1:0);
          if (!changed) assert.ok(metrics.http.reduce((a,b)=>a+b,0)<100000);
        }
        assert.equal((await editor.innerText()).trim(),"draft");
        assert.equal(await page.locator("[data-turn-id]").count(),1000);
      }
      runtime.getSnapshot=()=>({...original(),turns});
    }
    assert.deepEqual(errors,[]);
    await page.close();
  }
  // Force both a failed fetch and a newer live revision while history is
  // pending. Neither case may strand the preview or replace a newer answer.
  if (!process.argv[2]) for (const mode of ["offline","stale"]) {
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    const small=turns.slice(-60).map(t=>({...t,assistantText:"before"}));
    const base=original();
    let snapshot={...base,turns:small};
    runtime.getSnapshot=()=>snapshot;
    let release;
    const gate=new Promise(resolve=>{release=resolve});
    let requested=false;
    await page.route(url=>url.pathname.endsWith("/snapshot"),async route=>{
      requested=true;
      const earlier=snapshot;
      await gate;
      if (mode==="offline") return route.abort();
      return route.fulfill({json:{snapshot:earlier}});
    });
    const {handoffCode}=daemon.auth.mintHandoff(projectId);
    await page.goto(origin+"/#code="+handoffCode);
    await page.locator(".history-loading").waitFor();
    await page.locator('.composer-editor[contenteditable="plaintext-only"]').first().fill("preserved");
    assert.equal(await page.locator("[data-turn-id]").count(),6);
    const deadline=Date.now()+3000;
    while (!requested && Date.now()<deadline) await new Promise(r=>setTimeout(r,20));
    assert.ok(requested);
    const end={...small.at(-1),assistantText:"after"};
    snapshot={...snapshot,seq:base.seq+1,turns:[...small.slice(0,-1),end]};
    runtime.emit("broadcast",{type:"turn_upsert",turn:end,sessionKey:base.sessionKey,seq:snapshot.seq,
      statusLabel:base.statusLabel,isStreaming:false,isCompacting:false,isRetrying:false});
    await page.locator('[data-turn-id="history-999"]').getByText("after").first().waitFor();
    release();
    await page.locator('[data-turn-id="history-940"]').waitFor({state:"attached"});
    assert.equal(await page.locator(".history-loading").count(),0);
    assert.equal(await page.locator("[data-turn-id]").count(),60);
    assert.ok((await page.locator('[data-turn-id="history-999"]').innerText()).includes("after"));
    assert.equal((await page.locator(".composer-editor").first().innerText()).trim(),"preserved");
    await page.close();
    console.log("PASS history recovery",mode);
  }
} finally {
  await browser?.close();
  await daemon?.stop();
  await rm(root,{recursive:true,force:true});
}
