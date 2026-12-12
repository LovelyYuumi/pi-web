// Run after npm run build with Pi 1.10.0 on PATH. Uses a loopback scripted model and an isolated project.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { startPiWebServer } from "../../dist/daemon.js";

import {startMockOpenAiServer} from "../fixtures/mock-openai.mjs";
const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const root = await realpath(await mkdtemp(join(tmpdir(), "pi-plan-ui-")));
const agent = join(root, "agent");
const cwd = join(root, "sample");
const shots = process.env.PI_STUDIO_TEST_SHOTS;
const errors = [];
let daemon, browser, mock, release;
const checkpoint=new Promise(resolve=>{release=resolve;});
try {
  await mkdir(agent);
  await mkdir(cwd);
  await writeFile(join(cwd,"package.json"),JSON.stringify({packageManager:"npm@10",scripts:{test:"node --test",build:"echo private"}}));
  await writeFile(join(cwd,"README.md"),"Private readme text");
  const plan = {
    title:"修复历史记录排序",summary:"保持当前分支的时间顺序，避免混入其他分支的记录。",
    steps:[{title:"复现历史顺序错误"},{title:"修正列表顺序",detail:"保留原有分支选择"}],
    files:[{path:"history.js",action:"modify"}],verification:["node --test","检查空会话的显示效果","切换分支后草稿仍然保留"],
    requirements:[{text:"历史按时间排序",checks:[1]},{text:"空会话可正常打开，切换分支不丢草稿",checks:[2,3]}],
    risks:["已有草稿需要保留"]
  };
  const tools = [{name:"plan_ready",args:plan},null,
    {name:"bash",args:{command:"node --test"}},{name:"goal_blocked",args:{reason:"等待手动确认空会话"}},null,
    {name:"bash",args:{command:"node --test"}},{name:"goal_complete",args:{summary:"已修复",verification:"test passed"}},null,
    {name:"goal_blocked",args:{reason:"等待确认"}},null,
    {name:"run_subagents",args:{tasks:[
      {role:"researcher",task:"核对排序规则"},
      {role:"unavailable",task:"生成迁移数据"},
      {role:"reviewer",task:"复核排序测试",dependsOn:[1]},
      {role:"reviewer",task:"复核迁移结果",dependsOn:[2]}
    ]}}];
  let rateLimitAt = 0;
  mock = await startMockOpenAiServer({failureFor:n=>n===rateLimitAt ? {status:429,message:"Rate limit reached"} : undefined,toolReply:"方案已准备好。请核对修改范围和验证清单。",nextTool:async (_,n)=>{ if(n===4) await checkpoint; return tools[n-1]; }});
  await writeFile(join(cwd,"history.js"),"module.exports = values => values.slice().sort((a,b) => a-b);");
  await writeFile(join(cwd,"history.test.mjs"),"import {test} from 'node:test'; import assert from 'node:assert/strict'; import sort from './history.js'; test('sort',()=>assert.deepEqual(sort([3,1,2]),[1,2,3]));");
  await writeFile(join(agent,"settings.json"),JSON.stringify({defaultProvider:"local-mock",defaultModel:"mock-gpt",retry:{enabled:false,provider:{maxRetries:0}}}));
  await writeFile(join(agent,"models.json"),JSON.stringify({providers:{
    "local-mock":{baseUrl:mock.baseUrl,apiKey:"mock-local-key",api:"openai-completions",
      models:[{id:"mock-gpt",name:"Mock GPT",input:["text"],contextWindow:128000,maxTokens:4096}]}
  }}));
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
  page.setDefaultTimeout(10000);
  page.on("pageerror", e => errors.push(e.message));
  const {handoffCode} = daemon.auth.mintHandoff(projectId);
  let key;
  page.on("websocket",socket=>{
    const sessionKey=new URL(socket.url()).searchParams.get("sessionKey");
    if(sessionKey?.startsWith(projectId+":")) key=sessionKey;
  });
  await page.goto(daemon.url+"/#code="+handoffCode);
  const editor=page.locator(".composer-editor").first();
  await editor.waitFor();
  const timeout=Date.now()+5000;
  while(!key && Date.now()<timeout) await new Promise(r=>setTimeout(r,25));
  const session=daemon.runtimes.getRuntime(key);
  assert.ok(session);
  await session.setPermissionMode("standard");
  const toggle=page.locator(".header-summary-trigger");
  await toggle.click();
  const panel=page.locator(".header-summary-card:visible");
  await panel.getByRole("button",{name:"项目",exact:true}).click();
  await panel.getByText("npm run test",{exact:true}).waitFor();
  assert.doesNotMatch(await panel.innerText(),/private/i);
  await page.screenshot({path:shots && join(shots,"project.png")});
  await panel.getByRole("button",{name:"添加项目线索到草稿"}).click();
  await page.waitForFunction(()=>document.querySelector(".composer-editor").innerText.includes("npm run test"));
  assert.equal(mock.requests.length,0);
  assert.doesNotMatch(await editor.innerText(),/private/i);
  await editor.fill("");
  if (await panel.isVisible()) await toggle.click();
  await session.sendPrompt({message:"/plan 修复历史记录排序"});
  const banner=page.locator(".plan-mode-banner");
  const approve=banner.getByRole("button",{name:"转入 /goal 执行"});
  const shot=async name=>{if(shots)await page.screenshot({path:join(shots,name+".png")})};
  try {
    await banner.getByText("手动核对",{exact:true}).first().waitFor();
    assert.equal(await banner.locator(".plan-check-command").count(),1);
    await page.waitForFunction(()=>!document.querySelector(".plan-mode-action-btn")?.disabled);
    assert.equal(await banner.locator(".plan-coverage li").count(),2);
    await shot("plan");
    await page.emulateMedia({colorScheme:"dark",reducedMotion:"reduce"});
    await page.setViewportSize({width:390,height:760});
    await banner.locator(".plan-mode-checks").scrollIntoViewIfNeeded();
    await shot("plan-small");
    assert.ok(await banner.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await approve.click();
    await page.mouse.move(1,1);
    const progress=page.locator(".goal-check-progress");
    await progress.filter({hasText:"命令成功 1/1"}).waitFor();
    await shot("plan-progress");
    assert.ok(await page.locator(".goal-mode-banner").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await page.setViewportSize({width:320,height:568});
    assert.ok(await page.locator(".goal-mode-banner").evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot("plan-320");
    release();
    await page.locator(".goal-check-progress").waitFor({state:"detached"});
    const recovery=page.locator(".goal-recovery");
    await recovery.locator("summary").focus();
    await page.keyboard.press("Enter");
    await recovery.getByText("暂停前命令通过 1/1 项",{exact:true}).waitFor();
    assert.ok(await recovery.evaluate(el=>el.getBoundingClientRect().height<230));
    assert.match(await recovery.innerText(),/等待手动确认空会话/);
    assert.ok(await recovery.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot("paused-small");
    const details=page.locator("details.approved-plan").last();
    await details.locator("summary").click();
    assert.match(await details.innerText(),/node --test/);
    assert.match(await details.innerText(),/已有草稿需要保留/);
    await page.locator(".task-result").filter({hasText:"测试报告显示 1 项通过"}).waitFor();
    await page.waitForFunction(()=>!document.querySelector(".composer-circle-btn.is-stop"));
    assert.equal(mock.requests.length,5);
    await page.setViewportSize({width:1250,height:860});
    await editor.fill("保留这个草稿");
    await shot("paused");
    await recovery.getByRole("button",{name:"继续目标"}).click();
    await recovery.waitFor({state:"detached"});
    const review=page.locator(".goal-review");
    const accept=review.getByRole("button",{name:"确认验收"});
    await review.waitFor();
    assert.equal(await accept.isDisabled(),true);
    assert.equal(session.getSnapshot().pendingDialogs[0].goalReview.length,2);
    await page.locator(".toast-message").first().waitFor({state:"hidden",timeout:12000});
    await shot("acceptance");
    await page.setViewportSize({width:320,height:620});
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await review.getByRole("checkbox").first().check();
    assert.equal(await accept.isDisabled(),true);
    await review.getByRole("checkbox").last().focus();
    await page.keyboard.press("Space");
    assert.equal(await accept.isEnabled(),true);
    await accept.evaluate(el=>Promise.all(el.getAnimations().map(animation=>animation.finished)));
    await shot("acceptance-small");
    await accept.click();
    await review.waitFor({state:"detached"});
    await page.setViewportSize({width:1250,height:860});
    await page.waitForFunction(()=>!document.querySelector(".goal-mode-banner"));
    assert.match(await editor.innerText(),/保留这个草稿/);
    assert.equal(mock.requests.length,8);
    await page.getByText("方案验收记录",{exact:true}).last().click();
    await page.getByText("命令成功 1 项 · 手动确认 2 项",{exact:true}).waitFor();
    await shot("receipt");
    await session.sendPrompt({message:"/goal 等待确认"});
    await recovery.waitFor();
    const before = session.getSnapshot().turns.length;
    await recovery.getByRole("button",{name:"搁置"}).click();
    await recovery.waitFor({state:"detached"});
    assert.equal(session.getSnapshot().turns.length,before);
    assert.equal(mock.requests.length,10);
    assert.match(await editor.innerText(),/保留这个草稿/);
    await session.sendPrompt({message:"/team 分别检查历史排序和数据迁移"});
    const skipped=page.getByText("前置任务未完成，已跳过此任务。",{exact:true}).first();
    await skipped.waitFor();
    await page.waitForFunction(()=>!document.querySelector(".composer-circle-btn.is-stop"));
    const runs=session.getSnapshot().turns.at(-1).subagentRuns;
    assert.deepEqual(runs.map(r=>r.status),["completed","error","completed","cancelled"]);
    assert.equal(mock.requests.length,14);
    assert.ok(mock.requests.at(-1).messages.at(-1).content.includes("Batch incomplete"));
    await page.getByText("前置任务 #2",{exact:true}).first().waitFor();
    assert.equal(runs[3].skipped,true);
    await page.getByText("已跳过 1",{exact:true}).waitFor();
    for (const close of await page.locator(".toast-close-btn").all()) {
      if (await close.isVisible()) await close.click({timeout:500}).catch(()=>{});
    }
    await skipped.scrollIntoViewIfNeeded();
    await shot("dependencies");
    await page.setViewportSize({width:390,height:780});
    await page.locator(".subagent-batch").last().scrollIntoViewIfNeeded();
    await skipped.scrollIntoViewIfNeeded();
    assert.ok(await page.locator(".subagent-batch").last().evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot("dependencies-small");
    await page.setViewportSize({width:1250,height:860});
    const write=(path,content)=>({name:"write",args:{path,content}});
    const verify={name:"bash",args:{command:"node --test"}};
    const finish={name:"goal_complete",args:{summary:"已核对",verification:"node --test"}};
    tools.length=mock.requests.length;
    tools.push({name:"plan_ready",args:{...plan,title:"完善排序配置",files:[{path:"manifest.json",action:"create"}],
      requirements:[{text:"保留排序行为",checks:[1]}],verification:["node --test"]}},null,
      write("manifest.json","{bad"),write("review-notes.md","# 排序检查"),verify,finish,
      write("manifest.json","{}"),verify,finish,null);
    await session.sendPrompt({message:"/plan 完善排序配置"});
    await approve.click();
    await review.getByText("计划外改动 · review-notes.md",{exact:true}).waitFor();
    assert.equal(await review.getByRole("checkbox").count(),0);
    assert.match(await page.locator(".goal-mode-banner").innerText(),/修复 1\/2/);
    await page.locator(".toast-message").first().waitFor({state:"hidden",timeout:12000});
    await shot("quality");
    await page.setViewportSize({width:360,height:720});
    assert.ok(await review.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await shot("quality-small");
    await page.emulateMedia({colorScheme:"light",reducedMotion:"reduce"});
    await page.setViewportSize({width:1440,height:900});
    await review.getByRole("button",{name:"查看变更"}).click();
    await page.locator(".wb-review-content").getByText("排序检查",{exact:false}).first().waitFor();
    await shot("quality-diff");
    const acceptOne=review.getByRole("button",{name:"已核对，通过"});
    await acceptOne.click();
    await review.waitFor({state:"detached"});
    await page.getByText("已复核 2 个文件",{exact:true}).last().click();
    await page.getByText("已确认 1 个计划外文件",{exact:true}).waitFor();
    await page.getByText("自动修复 1 次",{exact:true}).waitFor();
    assert.match(await editor.innerText(),/保留这个草稿/);
    const receipt = page.locator(".task-result").filter({hasText:"已复核 2 个文件"}).last();
    await receipt.getByText("历史记录 · 已重新测试",{exact:true}).waitFor();
    assert.match(await receipt.locator("summary").innerText(),/测试报告显示 1 项通过/);
    await page.locator(".toast-message").first().waitFor({state:"hidden",timeout:12000});
    await receipt.evaluate(el=>el.scrollIntoView({block:"start"}));
    await shot("quality-done");
    console.log("PASS scoped review, corrective edit, direct diff, single decision, keyboard checklist and draft");
    if (!await panel.isVisible() && await toggle.isVisible()) await toggle.click();
    await panel.getByRole("button",{name:"项目",exact:true}).click();
    await panel.getByText("README.md",{exact:true}).click();
    await page.getByText("Private readme text",{exact:true}).first().waitFor();
    await page.waitForFunction(()=>!document.querySelector(".composer-circle-btn.is-stop"));
    const workbenchToggle = page.locator("button[aria-controls=workspace-workbench]").first();
    if (await workbenchToggle.getAttribute("aria-expanded")==="true") await workbenchToggle.click();
    rateLimitAt = mock.requests.length + 1;
    await session.sendPrompt({message:"/goal 核对历史记录排序，保留尚未发送的草稿"});
    await recovery.getByText("模型请求受限",{exact:true}).waitFor();
    const resumeLimited=recovery.getByRole("button",{name:"继续目标"});
    await recovery.locator("button.btn-primary-sm:enabled").waitFor();
    await page.locator(".toast-message").first().waitFor({state:"hidden",timeout:12000});
    for (const width of [1440,768,390,320]) {
      await page.setViewportSize({width,height:width===320?568:850});
      await page.emulateMedia({colorScheme:width<700?"dark":"light",reducedMotion:"reduce"});
      await recovery.locator("summary").focus();
      await page.keyboard.press("Space");
      await recovery.getByText(/请稍后继续/).waitFor();
      assert.ok(await recovery.evaluate(el=>{
        const [a,b] = [...el.querySelectorAll("button")].map(btn=>btn.getBoundingClientRect());
        const hit = document.elementFromPoint(b.x+b.width/2,b.y+b.height/2);
        return hit?.closest("button")===el.querySelectorAll("button")[1] && a.height===b.height && b.right<=innerWidth && b.bottom<=innerHeight && el.scrollWidth<=el.clientWidth+1;
      }));
      await shot("limited-"+width);
      await page.keyboard.press("Enter");
      assert.ok(await recovery.evaluate(el=>el.getBoundingClientRect().height<110));
      await resumeLimited.focus();
      assert.ok(await resumeLimited.isEnabled());
      await shot("summary-"+width);
    }
    assert.equal(mock.requests.length,rateLimitAt);
    tools.length=mock.requests.length;
    tools.push(finish,null);
    await page.keyboard.press("Enter");
    await recovery.waitFor({state:"detached"});
    assert.match(await editor.innerText(),/保留这个草稿/);
    await page.waitForFunction(()=>!document.querySelector(".goal-mode-banner, .composer-circle-btn.is-stop"));
    assert.equal(mock.requests.length,rateLimitAt+2);
    assert.match(JSON.stringify(mock.requests[rateLimitAt].messages.at(-1)),/继续目标/);
    console.log("PASS rate-limit pause, keyboard, button alignment and preserved draft at 320/390/768/1440");
    assert.deepEqual(errors,[]);
    console.log("PASS requirements, manual checklist, receipt, tracked vs manual checks, real goal progress, checkpoint resume and dismiss, draft retention, project file, dependency failure isolation and narrow layout");
  } catch(error) {
    console.log("diagnostics",mock.requests.length,session.getSnapshot().turns.flatMap(t=>t.toolCalls.map(tc=>[tc.toolName,tc.status])),await page.locator('.goal-check-progress').allTextContents());
    await shot("plan-failed");
    throw error;
  }
} finally {
  release();
  await browser?.close();
  await daemon?.stop();
  await mock?.close();
  await rm(root,{recursive:true,force:true});
}
