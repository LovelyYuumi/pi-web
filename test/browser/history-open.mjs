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
  const busy = process.env.PI_STUDIO_BUSY_HISTORY === "1";
  if (busy) {
    Object.defineProperty(runtime,"isBusy",{configurable:true,get:()=>true});
    turns.at(-1).status="running";
  }
  runtime.getSnapshot = () => ({...original(),turns,isStreaming:busy});
  daemon.runtimes.openProjectDefaultSession = async () => runtime;
  for (let trial=0;trial<5;trial++) {
    const page=await context.newPage();
    if (busy || !trial) await page.addInitScript(() => {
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
    const frame = busy ? await page.evaluate(()=>Math.max(0,...window.historyFrames)) : undefined;
    console.log(JSON.stringify({trial,httpBytes,firstInputMs,historyMs,deferred,frame}));
    if (busy && !process.argv[2]) assert.ok(frame<100000);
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
    if (!busy && trial===0) {
      const previous = original();
      for (const [revision, change] of ["none","tail","earlier","branch"].entries()) {
        if (revision) {
          const next = turns.map((turn,i) => i===999 ? {...turn,assistantText:"Answer "+change}
            : i===500 && revision>=2 ? {...turn,assistantText:"Edited earlier"} : turn);
          runtime.getSnapshot=()=>({...previous,turns:next,seq:previous.seq+revision,
            activeLeafId:change==="branch" ? "different" : previous.activeLeafId,
            historyVersion:"changed."+(previous.seq+revision)});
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
        if (revision) await page.locator('[data-turn-id="history-999"]').getByText("Answer "+change).first().waitFor();
        if (revision>=2) await page.locator('[data-turn-id="history-500"]').getByText("Edited earlier").first().waitFor();
        const metrics=await page.evaluate(()=>({
          http:performance.getEntriesByType("resource").filter(r=>r.name.endsWith("/snapshot")).map(r=>r.decodedBodySize),
          largestFrame:Math.max(...window.historyFrames)
        }));
        console.log(JSON.stringify({reconnect:true,change,...metrics}));
        if (!process.argv[2]) {
          assert.ok(metrics.largestFrame<100000);
          assert.ok(metrics.http.every(n=>n>0));
          assert.equal(metrics.http.filter(n=>n>50000000).length,revision>=2?1:0);
          if (revision<2) assert.ok(metrics.http.reduce((a,b)=>a+b,0)<100000);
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
  if (busy) delete runtime.isBusy;
  if (!process.argv[2] && !busy) {
    const page = await context.newPage();
    const {handoffCode}=daemon.auth.mintHandoff(projectId);
    const snapshot = {...original(),turns:turns.slice(0,60).map((t,i)=>({...t,
      assistantText:("中😊\n\"\\ "+i).repeat(2400)}))};
    runtime.getSnapshot=()=>snapshot;
    await page.goto(origin+"/#code="+handoffCode);
    const body=await page.evaluate(async key=>{
      const response=await fetch("/api/sessions/"+encodeURIComponent(key)+"/snapshot");
      if (response.headers.get("cache-control")!=="no-store") throw new Error("snapshot is cacheable");
      return response.json();
    },snapshot.sessionKey);
    assert.deepEqual(body.snapshot,JSON.parse(JSON.stringify(snapshot)));
    await page.close();
    console.log("PASS exact Unicode snapshot and cache headers");
  }
  if (!process.argv[2] && !busy) for (const mode of ["offline","stale","stream"]) {
    const page=await context.newPage();
    page.setDefaultTimeout(12000);
    if (mode==="stream") Object.defineProperty(runtime,"isBusy",{configurable:true,get:()=>true});
    const small=turns.slice(-60).map(t=>({...t,assistantText:"before"}));
    const base=original();
    let snapshot={...base,turns:small};
    runtime.getSnapshot=()=>snapshot;
    let release;
    const gate=new Promise(resolve=>{release=resolve});
    let requested=false;
    const frames=[];
    page.on("websocket",ws=>ws.on("framereceived",({payload})=>frames.push(payload.length)));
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
    // Search the preview before the matching older turn has arrived.
    await page.getByRole("button",{name:"会话菜单",exact:true}).click();
    await page.getByRole("menuitem",{name:"查找当前会话"}).click();
    const find = page.locator(".conversation-find");
    await find.locator("input").fill(mode === "stream" ? "Review 9" : "Review 940");
    await find.getByRole("status").filter({hasText:mode === "stream" ? "1/6" : "…"}).waitFor();
    const deadline=Date.now()+3000;
    while (!requested && Date.now()<deadline) await new Promise(r=>setTimeout(r,20));
    assert.ok(requested);
    const end={...small.at(-1),assistantText:"after"};
    snapshot={...snapshot,seq:base.seq+1,turns:[...small.slice(0,-1),end]};
    if (mode==="stream") {
      snapshot.turns.at(-1).assistantText="beforeafter";
      runtime.emit("broadcast",{type:"turn_delta",sessionKey:base.sessionKey,seq:snapshot.seq,
        turnId:end.id,field:"assistantText",delta:"after"});
    } else runtime.emit("broadcast",{type:"turn_upsert",turn:end,sessionKey:base.sessionKey,seq:snapshot.seq,
      statusLabel:base.statusLabel,isStreaming:false,isCompacting:false,isRetrying:false});
    await page.locator('[data-turn-id="history-999"]').getByText("after").first().waitFor();
    release();
    await page.locator('[data-turn-id="history-940"]').waitFor({state:"attached"});
    await find.getByRole("status").filter({hasText:mode === "stream" ? "1/60" : "1/1"}).waitFor();
    if (mode !== "stream") await page.locator('[data-turn-id="history-940"]:not([data-deferred-turn])').waitFor();
    if (mode==="stream") {
      assert.equal(await page.locator('[data-turn-id="history-999"]').getByText("beforeafter",{exact:true}).count(),1);
      assert.ok(Math.max(...frames)<8000,"ordered deltas should not force a full WS resync");
      delete runtime.isBusy;
    }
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
