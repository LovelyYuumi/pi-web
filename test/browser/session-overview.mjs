// node test/browser/session-overview.mjs after build. No model traffic or real projects.
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, writeFile, mkdtemp, realpath, rm } from "node:fs/promises";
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
let fixed = false;
const requests = [];
const site = createServer((req,res) => {
  requests.push([req.method,req.url]);
  if (req.url === "/redirect") {
    res.writeHead(302,{Location:"/unexpected"});
    res.end();
    return;
  }
  res.setHeader("Content-Type","text/html; charset=utf-8");
  res.end(`<!doctype html><meta name="viewport" content="width=device-width"><style>
    :root {color-scheme:light dark} body{font:18px system-ui;margin:20px}
    button{width:140px;height:36px}
    ${fixed ? "" : "@media(max-width:500px){ main{width:750px} aside{position:absolute;top:15px;left:10px;width:180px;height:52px;background:#404458} }"}
    </style><main><button>Check layout</button><aside></aside><p>Local preview</p></main>
    ${fixed ? "" : '<img src="/redirect"><script>fetch("/blocked",{method:"POST"}).catch(()=>{})</script>'}`);
});
try {
  await new Promise(resolve => site.listen(0,"127.0.0.1",resolve));
  const cwd = join(root, "atlas");
  await mkdir(cwd);
  execFileSync("git",["init","-q"],{cwd});
  execFileSync("git",["-c","user.name=Tester","-c","user.email=test@example.invalid","commit","--allow-empty","-qm","fixture"],{cwd});
  daemon = await startPiWebServer({
    preferredPort: 0, strictPort: true, offline: true, writeStateFiles: false,
    agentDirOverride: join(root,"agent"), sessionDirOverride: join(root,"sessions"), piBin
  });
  const origin = daemon.url;
  const {projectId,defaultFolderId} = daemon.runtimes.registerProject(cwd);
  browser = await chromium.launch({channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome"});
  const context = await browser.newContext({ viewport:{width:1411,height:836},reducedMotion:"reduce", serviceWorkers:"block" });
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await context.addInitScript(()=> {
    localStorage.setItem("pi-studio:welcome-guide:v1",JSON.stringify({completed:true,activeStep:7,steps:{}}));
  });
  await writeFile(join(cwd,"review.md"),"# Release checks\n\nVerified in the test workspace.");
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(6000);
  const shots = process.env.PI_STUDIO_TEST_SHOTS;
  const shot = async name => { if (shots) await page.screenshot({path:join(shots, name + ".png"),animations:"disabled"}); };
  try {
    let workspaceLoads = 0;
    page.on("request",request => {
      const url = new URL(request.url());
      if (url.pathname === "/api/projects" && url.searchParams.has("firstProject")) workspaceLoads++;
    });
    const stamp = Date.now();
    const waiting = {
      sessionId:"needs-input", filePath:join(root,"sessions","waiting.jsonl"), fileName:"waiting.jsonl",
      cwd, projectId, name:"确认数据迁移范围", firstMessage:"确认范围", messageCount:2,
      createdAt:new Date(stamp).toISOString(),modifiedAt:new Date(stamp).toISOString(),
      isActiveInWeb:true, activeSessionKey:"waiting", activeStatus:"waiting_input"
    };
    const unread = ["error","completed"].map(reason => ({...waiting, name:reason === "error" ? "检查构建异常" : "查看生成结果",
      sessionId:reason,fileName:reason+".jsonl",filePath:join(root,"sessions",reason+".jsonl"),activeSessionKey:reason,activeStatus:"idle"}));
    const ids = unread.map(s => projectId+":"+s.filePath);
    await page.route(url => url.pathname === "/api/sessions/ui-state", route => route.fulfill({json:{
      activitySeq:{[ids[0]]:1,[ids[1]]:2},readSeq:{},pinned:[],updatedAt:stamp,
      activityReason:{[ids[0]]:"error",[ids[1]]:"completed"}
    }}));
    await page.route(url => url.pathname === "/api/projects" || url.pathname === "/api/projects/"+projectId+"/sessions", async route => {
      const response = await route.fetch();
      const data = await response.json();
      if (data.sessions) data.sessions.push(waiting,...unread);
      if (data.sessionsByProject) data.sessionsByProject[projectId]=[waiting,...unread];
      await route.fulfill({response,json:data});
    });
    const change = (path, n) => ({path,folderId:defaultFolderId,relPath:path,kind:"edited",
      source:"edit",added:n,removed:2,revertible:false});
    const code=change("src/search.ts",18), doc=change("review.md",7);
    const prompts = ["支持按文件名搜索","修复切换项目后的搜索状态","记录回归步骤并验证搜索结果"];
    let received = false;
    await page.routeWebSocket(url=>url.pathname==="/ws" && url.searchParams.get("sessionKey")?.startsWith(projectId+":"), socket=>{
      const server = socket.connectToServer();
      server.onMessage(raw=>{
        const frame = JSON.parse(raw.toString());
        if (frame.type !== "snapshot" || received) return;
        received = true;
        const s = frame.snapshot;
        s.seq += 100; // Keep the mock ahead of the empty fixture's startup HTTP refresh.
        s.sessionFileChanges=[{...doc,latestTurnId:"r3",turnCount:2},{...code,latestTurnId:"r1",turnCount:1}];
        s.turns = prompts.map((text,i)=>({
          id:"r"+(i+1), userEntryId:"entry"+i, assistantLeafEntryId:"leaf"+i, userMessage:{text,timestamp:stamp},
          startedAt:stamp, completedAt:stamp+12000, status:i===1?"interrupted":"completed",
          assistantText:i===2?"已更新 `review.md`，记录了复现步骤。\n\n当前还有一项测试失败，切换项目后搜索框仍然保留旧内容。":
            "已完成检索逻辑调整。\n\n"+"- 确认文件范围和相对路径。\n".repeat(12),
          taskUsage:i===2?{strategy:"economy",model:"demo/local",calls:1,children:0,reason:"current",input:1200,
            cacheRead:8400,cacheWrite:400,output:100,unknown:0,subscription:false,estimatedUsd:.0017,cacheDeltaUsd:.00746,cacheDecision:"reuse"}:undefined,
          contextReuse:i===2?{bytes:22200,readReferences:3,repeats:639,comparisons:1,systemChanged:false,modelChanged:false,toolsChanged:false}:undefined,
          cacheUsage:i===2?{input:1200,cacheRead:8400,cacheWrite:400,lastRead:8400}:undefined,
          metrics:i===2?{ttftMs:260,llmDurationMs:3000,outputTokens:100,llmCallCount:1}:undefined,
          thinkingBlocks:[],toolCalls:i===2?[{
            toolName:"bash",toolCallId:"a",argsPreview:"command=vitest run search.test.ts",
            exitCode:1,checkBase:{head:"abcd".repeat(10),dirty:true},recordedAt:stamp+9200,startedAt:3200,completedAt:9200,durationMs:6000,
            previewText:"Tests 1 failed | 7 passed",status:"error",isError:true,totalBytes:26,bufferedBytes:26,truncated:false
          }]:[],
          fileChanges:i===2?[doc]:i===0?[code,doc]:[],
          subagentRuns:i===2?["实现搜索范围","修复切换项目状态"].map((task,n)=>({
            runId:"agent"+n,batchId:"b",role:"coder",task,tools:["edit"],
            status:"completed",sharedWriteTarget:"src/search.ts",startedAt:stamp,endedAt:stamp+4000,toolCount:2,outputPreview:"完成修改"})):[],
          summaryLabel:"",liveStatusText:"",stats:{toolCallCount:i===2?1:0,toolErrorCount:i===2?1:0,thinkingBlockCount:0}
        }));
        socket.send(JSON.stringify(frame));
      });
    });
    const {handoffCode}=daemon.auth.mintHandoff(projectId);
    await page.goto(origin+"/#code="+handoffCode);
    await page.locator('[data-turn-id="r3"]').waitFor();
    const editor=page.locator(".composer-editor");
    await editor.fill("待补充的草稿");
    assert.ok(await editor.evaluate(el => el.dispatchEvent(new KeyboardEvent("keydown",
      {key:"ArrowUp", altKey:true, bubbles:true, cancelable:true}))), "Editor owns option-arrow");
    const toggle=page.locator(".header-summary-trigger");
    await toggle.click();
    const panel=page.locator(".header-summary-card:visible");
    await panel.locator(".overview-check[data-result=failed]").waitFor();
    await page.evaluate(()=>document.fonts.ready);
    await panel.locator(".shared-write-notice").waitFor();
    assert.equal((await panel.innerText()).split("src/search.ts").length - 1, 1);
    assert.equal(await page.locator('[data-turn-id="r3"] .shared-write-notice').count(),1);
    assert.equal(await panel.locator(".overview-artifact .num").innerText(),"#3");
    await shot("overview");
    assert.equal(await panel.locator(".overview-agent").count(),2);
    assert.equal(await panel.locator(".header-summary-file").count(),2);
    await panel.locator(".overview-filters:visible button").last().click();
    assert.equal(await panel.locator(".header-summary-file").count(),1);
    await panel.getByText("本轮差异",{exact:true}).waitFor();
    assert.equal(await page.locator(".task-check").count(),0);
    await panel.locator(".overview-check").click();
    await page.locator('[data-turn-id="r3"] .task-result details[open]').waitFor();
    await page.locator(".task-check pre").filter({hasText:"Tests 1 failed | 7 passed"}).waitFor();
    const card = page.locator('[data-turn-id="r3"]');
    assert.equal(await page.locator('[data-turn-id="r1"] .task-result').count(),0,"Files alone are not checks");
    assert.doesNotMatch(await card.locator(".task-result").innerText(), /缓存|模型响应|工具执行|任务明细/);
    assert.match(await card.locator(".task-check").first().innerText(),/6\.00 s/);
    await page.locator(".task-cache-rate").filter({hasText:"84.0%"}).waitFor();
    await page.locator(".task-check").filter({hasText:"abcdabcdab"}).waitFor();
    await card.locator(".task-cache-rate").click();
    await card.getByRole("tab",{name:"Token 与费用",selected:true}).waitFor();
    await card.getByRole("tabpanel").filter({hasText:"$0.0075"}).waitFor();
    await page.locator(".context-details").filter({hasText:"21.7 KiB"})
      .filter({hasText:"引用相同文件内容 3 次"}).filter({hasText:"639 行重复日志"}).waitFor();
    await shot("turn-usage");
    await card.getByRole("tab",{name:"性能概览"}).click();
    const performance = await card.getByRole("tabpanel").innerText();
    assert.match(performance,/6\.00 s/);
    assert.match(performance,/260 ms/);
    assert.match(performance,/3\.00 s/);
    await page.keyboard.press("Escape");
    await card.locator(".tps-tooltip").waitFor({state:"detached"});
    await shot("evidence");
    await page.getByRole("button",{name:"核对当前版本"}).click();
    await page.getByText("提交已变化，请复测。").waitFor();
    await page.getByRole("button",{name:"添加复测请求到草稿"}).click();
    await page.waitForFunction(()=>document.querySelector(".composer-editor").innerText.includes("vitest run search.test.ts"));
    assert.match(await editor.innerText(),/待补充的草稿/);
    await editor.fill("待补充的草稿");
    await panel.getByRole("button",{name:"用量",exact:true}).click();
    const usage=panel.locator(".overview-insights");
    assert.match(await usage.innerText(),/84.0%/);
    assert.match(await usage.innerText(),/\$0.0017/);
    assert.match(await usage.innerText(),/0 \/ 1/);
    await page.locator(".toast-message").filter({hasText:"已添加到聊天输入框"}).waitFor({state:"hidden"});
    await shot("session-cost");
    await panel.getByRole("button",{name:"时间线",exact:true}).click();
    const search=panel.locator("input");
    await search.fill("search.ts");
    assert.equal(await panel.locator(".overview-event").count(),1);
    await search.press("Enter");
    await page.locator('.conv-rail-tick[aria-current=step]').filter({hasText:"支持按文件名搜索"}).waitFor({state:"attached"});
    await search.fill("");
    await panel.locator(".overview-filters:visible button").last().click();
    assert.equal(await panel.locator(".overview-event").count(),2);
    await shot("timeline");
    await search.fill("#3");
    await search.press("Enter");
    await panel.locator(".overview-tabs button").first().click();
    await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
    for (const [width,height] of [[1366,740],[1024,576],[720,500],[390,700],[320,510]]) {
      await page.setViewportSize({width,height});
      await panel.locator(".overview-output").waitFor({ state: "attached" });
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1), "Overview clipped at "+width);
      assert.ok(await card.locator(".task-result").evaluate(el=>el.scrollWidth<=el.clientWidth+1),"Checks clipped at "+width);
      if (width===390 || width===1366) await shot("overview-"+width);
      if (width === 390) {
        await page.locator(".feed-scroll").evaluate(el=>{el.scrollTop=0;});
        await page.locator(".scroll-latest-btn").waitFor();
        assert.ok(await page.locator(".scroll-latest-btn").evaluate(el =>
          el.getBoundingClientRect().bottom <= document.querySelector(".feed-scroll").getBoundingClientRect().top + 1
        ), "Compact navigation must not cover the conversation");
      }
    }
    await panel.locator(".overview-local summary").click();
    const local=panel.locator(".overview-local");
    const add=local.locator(".header-summary-link");
    await local.locator("input").fill("https://example.com:3000");
    assert.equal(await add.isDisabled(),true);
    await local.locator("input").fill("http://localhost:"+new URL(origin).port);
    assert.equal(await add.isDisabled(),true);
    await local.locator("input").fill("http://localhost:5173");
    assert.equal(await add.isEnabled(),true);
    assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.setViewportSize({width:1450,height:820});
    await add.scrollIntoViewIfNeeded();
    assert.equal(workspaceLoads,1,"Resizing across the phone breakpoint must not reopen the project");
    await shot("checklist");
    if (process.env.PI_STUDIO_REVIEW_E2E) {
      await local.locator("input").fill("http://127.0.0.1:"+site.address().port);
      const run = local.locator(".local-start");
      await run.click();
      const cards = local.locator(".local-result");
      await cards.nth(3).waitFor({timeout:48000});
      assert.match(await cards.first().innerText(),/横向溢出/);
      assert.match(await cards.first().innerText(),/疑似遮挡/);
      assert.match(await cards.first().innerText(),/已限制/);
      assert.doesNotMatch(await cards.last().innerText(),/横向溢出/);
      assert.ok(requests.every(([method,path]) => method==="GET" && path!=="/unexpected"));
      await cards.last().scrollIntoViewIfNeeded();
      await shot("browser-checks");
      await cards.first().click();
      await page.locator(".image-lightbox").waitFor();
      await page.keyboard.press("Escape");
      await page.locator(".image-lightbox").waitFor({state:"hidden"});
      fixed=true;
      await run.click();
      await cards.nth(3).waitFor({timeout:48000});
      assert.equal(await cards.filter({hasText:"首屏未发现明显异常"}).count(),4);
      await page.setViewportSize({width:390,height:680});
      assert.ok(await panel.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
      await page.setViewportSize({width:1450,height:820});
      console.log("PASS local review: isolated screenshots, obstruction, overflow, blocked POST and redirect, clean rerun");
    }
    await add.click();
    await page.waitForFunction(()=>document.querySelector(".composer-editor").innerText.includes("390, 1366"));
    assert.match(await editor.innerText(),/待补充的草稿/);
    await editor.fill("待补充的草稿");
    // Select the appended draft as soon as it appears, before the next paint.
    await editor.evaluate(el => {
      const observer = new MutationObserver(() => {
        if (!el.textContent.includes("review.md")) return;
        observer.disconnect();
        document.getSelection().selectAllChildren(el);
      });
      observer.observe(el, { childList: true });
    });
    await panel.locator(".overview-artifact .btn-ghost-sm").last().click();
    await page.waitForFunction(()=>document.querySelector(".composer-editor").innerText.includes("review.md"));
    assert.match(await editor.innerText(),/#3/);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(resolve)));
    assert.match(await page.evaluate(() => document.getSelection().toString()), /review\.md/);
    await page.keyboard.insertText("待补充的草稿");
    assert.equal(await editor.innerText(),"待补充的草稿");
    await panel.locator(".overview-output").first().click();
    await page.getByText("Verified in the test workspace.",{exact:false}).first().waitFor();
    assert.equal(await editor.innerText(),"待补充的草稿");
    await toggle.click();
    await page.locator(".header-summary-preview .overview-tabs").waitFor();
    await page.keyboard.press("Escape");
    await page.locator(".header-summary-preview .overview-tabs").waitFor({state:"hidden"});
    await page.locator(".wb-pane-close").first().click();
    const attention=page.locator(".sidebar-attention");
    await attention.click();
    await page.locator(".tree-session-entry").filter({hasText:waiting.name}).first().waitFor();
    const waitingRow = page.locator(".tree-session-row").filter({hasText:waiting.name}).first();
    await waitingRow.hover();
    assert.ok(await waitingRow.evaluate(row => {
      const live = row.querySelector(".tree-session-live");
      const menu = row.querySelector(".tree-session-menu");
      return live.checkVisibility({opacityProperty:true}) &&
        live.getBoundingClientRect().right <= menu.getBoundingClientRect().left;
    }), "Waiting indicator should remain visible alongside the session menu");
    await attention.click();
    assert.equal(await attention.getAttribute("aria-pressed"),"false");
    for (const [i,label] of ["未读异常","完成未读"].entries()) {
      await page.locator("#sidebar-session-filter").click();
      await page.getByRole("option",{name:label+" (1)"}).click();
      await page.locator(".tree-session-entry").filter({hasText:unread[i].name}).first().waitFor();
      assert.equal(await page.locator(".tree-session-entry:visible").count(),1);
    }
    await page.route(url=>url.pathname==="/api/magpie/status",route=>route.fulfill({status:503,json:{error:"offline"}}));
    const sessions = join(root,"agent","sessions","fixture");
    await mkdir(sessions,{recursive:true});
    const rows = ["a","a","b","b"].map((model,i)=>JSON.stringify({
      type:"message",id:"entry"+i,parentId:"entry"+(i-1),message:{role:"assistant",model,provider:"fixture",
        stopReason:"stop",timestamp:Date.now()-5000+i*500,
        usage:{input:i===2?80:10,cacheRead:i===2?10:80,cacheWrite:10,output:50,cost:{total:0.03}}}
    }));
    await writeFile(join(sessions,"cache.jsonl"),rows.join("\n"));
    await page.setViewportSize({width:1366,height:800});
    await page.goto(origin+"/settings/usage?project="+projectId);
    const comparison = page.locator(".usage-follow-ups");
    await comparison.locator("summary").click();
    await comparison.getByText("80.0%",{exact:true}).waitFor();
    await comparison.getByText("10.0%",{exact:true}).waitFor();
    await comparison.getByText("样本较少，仅供参考").first().waitFor();
    const hourly = page.locator(".usage-hourly-bars");
    await hourly.press("Home");
    assert.equal(await hourly.getAttribute("aria-valuenow"),"1");
    await hourly.press("End");
    assert.equal(await hourly.getAttribute("aria-valuenow"),"24");
    await comparison.scrollIntoViewIfNeeded();
    await shot("cache");
    await page.setViewportSize({width:390,height:720});
    await comparison.scrollIntoViewIfNeeded();
    assert.ok(await comparison.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot("cache-small");
    await page.setViewportSize({width:1366,height:800});
    await page.goto(origin+"/settings/service?project="+projectId);
    const check=page.locator('details[data-setting="环境自检"]');
    await check.locator("summary").click();
    await check.getByRole("button",{name:"开始检测"}).click();
    await check.getByText("已通过系统权限预检",{exact:false}).waitFor();
    await check.getByText("检测失败，可稍后重试。").waitFor();
    await check.scrollIntoViewIfNeeded();
    await shot("environment");
    await page.setViewportSize({width:320,height:560});
    assert.ok(await check.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    assert.deepEqual(errors,[]);
    console.log("PASS overview: latest/session, evidence, timeline, output preview, waiting filter, responsive layout and draft retention");
  } catch (error) {
    await shot("overview-failed");
    console.log(errors);
    throw error;
  }
} finally {
  site.close();
  await browser?.close();
  await daemon?.stop();
  await rm(root,{recursive:true,force:true});
}
