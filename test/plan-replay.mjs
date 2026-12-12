// Run after npm run build. Real Pi and workspace, scripted loopback responses, no model account.
import { mkdtempSync, mkdirSync, existsSync, readFileSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";

const dist = resolve("dist");
const {SessionRuntime} = await import(pathToFileURL(join(dist,"server/session-runtime.js")).href);
const {ExecutionPolicy} = await import(pathToFileURL(join(dist,"server/execution-policy.js")).href);

import { tasks } from "./fixtures/repair-tasks.mjs";

const interruptions = ["auto","exhausted","auth","rate","network","provider","crash"];
const qualityModes = ["review-fix","outside","repair-limit","economy-limit","budget-stop"];

async function run([task,moduleName,good,bad,test],mode) {
  const clean = readFileSync(join(dist,"shared",moduleName+".js"),"utf8");
  const broken = clean.replace(good,bad);
  assert.notEqual(broken,clean);
  const root = realpathSync(mkdtempSync(join(tmpdir(),"pi-plan-")));
  const cwd = join(root,"fixture");
  const agentDir = join(root,"agent");
  const sessionDir = join(root,"sessions");
  const plan = {title:"Repair "+task, summary:"Reproduce and fix the regression.",
    steps:[{title:"Restore behavior", detail:"Preserve exported signatures"}],
    files:[{path:"target.mjs",action:"modify"}],
    verification:["npm test --silent","npm test --silent"],risks:["Keep existing behavior"]};
  const verify = {name:"bash",args:{command:"npm test --silent"}};
  const done = {name:"goal_complete",args:{summary:"Fixed", verification:"Tests passed"}};
  const trust = mode==="trust";
  const drift = mode==="drift";
  const decline = mode==="decline" || mode==="late";
  const manual = mode==="accept" || decline;
  if (manual || drift) {
    plan.verification = ["npm test --silent",...(manual ? ["Inspect the result manually"] : [])];
    plan.requirements = [{text:"Fix "+task,checks:manual?[1,2]:[1]}];
  }
  const recovery = mode==="resume";
  const masked = mode==="masked";
  const premature = mode==="premature" || masked;
  const quality = qualityModes.includes(mode);
  const interrupt = interruptions.includes(mode);
  const native = mode==="auto" || mode==="exhausted";
  const goal = interrupt || mode==="goal" || premature || recovery || manual || drift || quality;
  const steps = [{name:"read",args:{path:"target.mjs"}},{name:"plan_ready",args:plan},null,
    trust ? null : verify, ...(premature?[done]:[]),
    {name:"edit",args:{path:"target.mjs",oldText:bad,newText:good}},
    verify, ...(drift?[done,verify]:[]), ...(recovery ? [
      {name:"goal_blocked",args:{reason:"check workspace"}},null,
      null, // unrelated prompt after restarting Pi
      done,verify
    ] : []), ...(goal?[done]:[]),
    ...(mode==="late"?[{name:"write",args:{path:"late.txt",content:"unexpected"}}]:[]), null];
  if (quality) {
    const edit={name:"edit",args:{path:"target.mjs",oldText:bad,newText:good}};
    const write=(path,content)=>({name:"write",args:{path,content}});
    const unwanted=write("unexpected.txt","must not run");
    const flows={
      "review-fix":[edit,write("manifest.json","{bad"),verify,done,write("manifest.json","{}"),verify,done],
      outside:[edit,write("notes.md","review me"),verify,done],
      "repair-limit":[verify,write("try-one.txt","1"),verify,write("try-two.txt","2"),verify,unwanted],
      "economy-limit":[verify,write("try-one.txt","1"),verify,unwanted],
      "budget-stop":[verify,unwanted]
    };
    if (mode==="review-fix") plan.files.push({path:"manifest.json",action:"create"});
    steps.splice(3,steps.length-3,...flows[mode],null);
  }
  if (interrupt) {
    steps.splice(3,steps.length-3,{name:"edit",args:{path:"target.mjs",oldText:bad,newText:good}},
      null,...(mode==="exhausted"?[null]:[]),verify,done,null);
  }
  const extra = "\n// concurrent edit to preserve\n";
  const mock = await startMockOpenAiServer({failureFor:n => {
    if (native && (n===5 || (mode==="exhausted" && n===6))) return {status:503,message:"Service unavailable"};
    if (!interrupt || n!==5) return;
    if (mode==="crash") return "hold";
    return {status:{auth:401,rate:429,network:408,provider:503}[mode],
      message:({auth:"Unauthorized",rate:"Rate limit",network:"Request timeout",provider:"Service unavailable"})[mode]+" private-sentinel"};
  },nextTool:(_body,n)=>{
    if (drift && n===7) writeFileSync(target,readFileSync(target,"utf8")+extra);
    return steps[n-1];
  }});
  const execution = new ExecutionPolicy();
  const rt = new SessionRuntime({sessionKey:"test",projectId:"fixture",projectName:"fixture",
    piBin:"pi", agentDir,cwd,sessionDir,execution,offline:true});
  const target=join(cwd,"target.mjs");
  try {
    for (const dir of [cwd,agentDir,sessionDir]) mkdirSync(dir);
    if (masked) writeFileSync(join(cwd,"wrapper.mjs"),
      'try { await import("./verify.mjs"); } catch { console.log("test result: FAILED. 1 passed; 1 failed"); }');
    writeFileSync(join(cwd,"package.json"),JSON.stringify({private:true,scripts:{test:masked?"node wrapper.mjs":"node verify.mjs"}}));
    writeFileSync(join(cwd,"target.mjs"),clean.replace(good,bad));
    writeFileSync(join(cwd,"verify.mjs"),[
      'import * as m from "./target.mjs";',
      'import assert from "node:assert/strict";',
      'console.log("BEGIN local regression");',
      'console.log("CHECKPOINT evidence");',
      test,
      'console.log("VERIFIED regression");'
    ].join("\n"));
    if (trust) {
      mkdirSync(join(cwd,".pi"));
      writeFileSync(join(cwd,".pi","settings.json"),JSON.stringify({defaultTools:["read","bash","edit","write","plan_ready"]}));
      writeFileSync(join(agentDir,"trust.json"),JSON.stringify({[cwd]:true}));
    }
    writeFileSync(join(agentDir,"settings.json"),JSON.stringify({defaultProvider:"local-mock",defaultModel:"mock-gpt",
      ...(interrupt?{retry:{enabled:native,baseDelayMs:20,maxRetries:1,provider:{maxRetries:0}}}:{}),
      ...(trust?{defaultTools:["read","plan_ready"]}:{})}));
    writeFileSync(join(agentDir,"models.json"),JSON.stringify({providers:{
      "local-mock":{baseUrl:mock.baseUrl,apiKey:"mock-local-key",api:"openai-completions",
        models:[{id:"mock-gpt",name:"Mock GPT",input:["text"],contextWindow:128000,maxTokens:4096}]}
    }}));

    await rt.ensureStarted();
    assert.equal(rt.getSnapshot().model?.provider,"local-mock");
    await rt.setPermissionMode("standard");
    const waitUntil=async fn=>{
      const deadline=Date.now()+12000;
      while (!fn() && Date.now()<deadline) await wait(20);
      assert.ok(fn(),task+" timed out after "+mock.requests.length+" requests");
    };
    const started=performance.now();
    await rt.sendPrompt({message:"/plan Repair "+task});
    await waitUntil(()=>mock.requests.length>=3 && !rt.isBusy);
    const state=JSON.parse(rt.getSnapshot().extensionStatuses["pi-studio-plan"]);
    assert.equal(state.status,"awaiting_approval");
    assert.deepEqual(state.plan.verification,[...new Set(plan.verification)]);
    assert.equal(readFileSync(target,"utf8"),broken);
    if (trust) {
      const entries=readFileSync(rt.getSnapshot().sessionFile,"utf8").trim().split("\n").map(line=>JSON.parse(line));
      const selection=entries.findLast(e=>e.customType==="pi-studio-plan-state")?.data.toolSelection;
      assert.ok(selection?.names.includes("write"),"trusted project did not have write in its baseline");
      writeFileSync(join(agentDir,"trust.json"),JSON.stringify({[cwd]:false}));
      assert.equal(await rt.reloadForConfigChange(),"reloaded");
      await rt.sendPrompt({message:"/plan stop"});
      await rt.sendPrompt({message:"Check the available tools"});
      await waitUntil(()=>mock.requests.length>=4 && !rt.isBusy);
      const exposed = mock.requests[3].tools.map(t=>t.function.name);
      assert.ok(exposed.includes("read"));
      assert.ok(!exposed.some(name=>["bash","write","edit"].includes(name)),"project tools survived revocation");
      assert.equal(readFileSync(target,"utf8"),broken);
      return {task,mode,requests:mock.requests.length,revocation:true};
    }
    if (mode==="goal") {
      assert.equal(await rt.reloadForConfigChange(),"reloaded");
      assert.ok(rt.getSnapshot().permission.effectiveReadOnly);
    }
    const message = "/plan approve --rev "+state.revision+" --leaf "+state.leafId+" --session "+state.sessionId+
       (goal?" --goal":mode==="noRun"?" --no-run":"");
    await assert.rejects(rt.sendPrompt({message:message.replace("--rev 1","--rev 2")}),/方案版本/);
    rt.configureExecution({...rt.executionView(),pool:["local-mock/mock-gpt"],allowPaid:false,
      mode:mode==="economy-limit"?"economy":"balanced",taskUsd:mode==="budget-stop" ? 0.05 : null});
    if (mode==="noRun") {
      await rt.sendPrompt({message});
      assert.ok(!rt.getSnapshot().extensionStatuses["pi-studio-plan"]);
      assert.equal(mock.requests.length,3);
      assert.equal(readFileSync(target,"utf8"),broken);
      return {task,mode,requests:mock.requests.length};
    }
    async function approve(confirmed,command=message) {
      const before = mock.requests.length;
      const pending=rt.sendPrompt({message:command});
      const dialog=()=>rt.getSnapshot().pendingDialogs.find(d=>d.executionCost);
      await waitUntil(()=>!!dialog());
      assert.equal(mock.requests.length,before);
      rt.respondExtensionDialog(dialog().id,{confirmed});
      return pending;
    }
    await assert.rejects(approve(false),/取消/);
    assert.ok(rt.getSnapshot().extensionStatuses["pi-studio-plan"]);
    assert.equal(execution.view().reservedUsd,0);
    await approve(true);
    if (interrupt) {
      const paused = () => JSON.parse(rt.getSnapshot().extensionStatuses["pi-studio-goal-recovery"] || "null");
      await waitUntil(()=>mock.requests.length>=5);
      assert.equal(readFileSync(target,"utf8"),clean);
      if (mode==="crash") {
        // Kill only this fixture's child, after its successful edit is journaled.
        const child = rt.rpc?.child;
        assert.ok(child?.pid && child.exitCode===null);
        child.kill("SIGKILL");
        await waitUntil(()=>rt.currentProcessState==="crashed");
        await rt.recover();
      }
      if (mode==="auto") {
        await waitUntil(()=>!rt.isBusy);
        assert.ok(!paused());
        assert.equal(mock.requests.length,steps.length);
        const calls=rt.getSnapshot().turns.flatMap(t=>t.toolCalls);
        assert.equal(calls.filter(c=>c.toolName==="edit").length,1);
        const receipt=calls.at(-1).goalAcceptance;
        assert.equal(receipt?.commands,1);
        assert.equal(execution.view().reservedUsd,0);
        assert.match(execFileSync(process.execPath,["verify.mjs"],{cwd,encoding:"utf8"}),/VERIFIED regression/);
        return {task,mode,requests:mock.requests.length,edits:1,receipt};
      }
      await waitUntil(()=>paused() && !rt.isBusy);
      const checkpoint=paused();
      assert.equal(checkpoint.cause,mode==="crash"?"interrupted":native?"provider":mode);
      assert.equal(checkpoint.edits,1);
      assert.ok(!JSON.stringify(checkpoint).includes("private-sentinel"));
      assert.equal(mock.requests.length,native?6:5);
      assert.equal(execution.view().reservedUsd,0);
      const resume="/goal resume --checkpoint "+checkpoint.checkpoint;
      await assert.rejects(approve(false,resume),/取消/);
      assert.equal(mock.requests.length,native?6:5);
      await approve(true,resume);
      await waitUntil(()=>mock.requests.length>=steps.length && !rt.isBusy);
      assert.equal(mock.requests.length,steps.length);
      assert.ok(!paused());
      await assert.rejects(rt.sendPrompt({message:resume}),/暂停目标/);
      const snapshot=rt.getSnapshot();
      const calls=snapshot.turns.flatMap(t=>t.toolCalls);
      assert.equal(calls.filter(c=>c.toolName==="edit").length,1);
      assert.equal(calls.at(-1).goalAcceptance?.commands,1);
      assert.equal(calls.at(-1).goalAcceptance?.reviewed,1);
      assert.equal(readFileSync(target,"utf8"),clean);
      assert.match(execFileSync(process.execPath,["verify.mjs"],{cwd,encoding:"utf8"}),/VERIFIED regression/);
      assert.equal(execution.view().reservedUsd,0);
      return {task,mode,requests:mock.requests.length,edits:checkpoint.edits,receipt:calls.at(-1).goalAcceptance};
    }
    if (quality) {
      if (mode==="outside") {
        const review=()=>rt.getSnapshot().pendingDialogs.find(d=>d.goalReview);
        await waitUntil(()=>!!review());
        assert.deepEqual(review().goalReview,["计划外改动 · notes.md"]);
        assert.equal(review().goalReviewPath,"notes.md");
        rt.respondExtensionDialog(review().id,{confirmed:true});
      }
      await waitUntil(()=>mock.requests.length>=steps.length && !rt.isBusy);
      assert.equal(mock.requests.length,steps.length);
      const snap=rt.getSnapshot();
      const state=readFileSync(snap.sessionFile,"utf8").trim().split("\n").map(l=>JSON.parse(l))
        .findLast(e=>e.customType==="pi-studio-goal-state").data;
      if (mode==="review-fix" || mode==="outside") {
        assert.equal(state.status,"completed");
        assert.equal(state.acceptance.reviewed,2);
        assert.equal(state.acceptance.partial,false);
        assert.equal(state.acceptance.repairs,mode==="review-fix"?1:0);
        assert.equal(state.acceptance.outside,mode==="outside"?1:0);
        if (mode==="review-fix") {
          assert.match(JSON.stringify(mock.requests[7].messages.at(-1)),/invalid JSON/);
          assert.deepEqual(JSON.parse(readFileSync(join(cwd,"manifest.json"),"utf8")),{});
        }
        assert.equal(readFileSync(target,"utf8"),clean);
        assert.match(execFileSync(process.execPath,["verify.mjs"],{cwd,encoding:"utf8"}),/VERIFIED regression/);
      } else {
        assert.equal(state.status,"blocked");
        assert.match(state.reason,mode==="budget-stop"?/预算/:/修复上限/);
        assert.equal(existsSync(join(cwd,"unexpected.txt")),false);
        assert.equal(existsSync(join(cwd,"try-one.txt")),mode!=="budget-stop");
        assert.equal(existsSync(join(cwd,"try-two.txt")),mode==="repair-limit");
        assert.equal(readFileSync(target,"utf8"),broken);
      }
      assert.equal(execution.view().reservedUsd,0);
      return {task,mode,outcome:state.status,requests:mock.requests.length,acceptance:state.acceptance};
    }
    if (manual) {
      const review = () => rt.getSnapshot().pendingDialogs.find(d=>d.goalReview);
      await waitUntil(()=>!!review());
      assert.deepEqual(review().goalReview,["#2 · Inspect the result manually"]);
      assert.equal(mock.requests.length,7);
      assert.ok(!rt.getSnapshot().extensionStatuses["pi-studio-goal-recovery"]);
      rt.respondExtensionDialog(review().id,{confirmed:mode==="accept"});
    }
    if (recovery) {
      const paused = () => JSON.parse(rt.getSnapshot().extensionStatuses["pi-studio-goal-recovery"] || "null");
      await waitUntil(()=>mock.requests.length===8 && !rt.isBusy && !!paused());
      const stale = paused().checkpoint;
      assert.equal(readFileSync(target,"utf8"),clean);
      assert.equal(await rt.reloadForConfigChange(),"reloaded");
      await waitUntil(()=>!!paused() && !rt.isBusy);
      assert.notEqual(paused().checkpoint,stale);
      await assert.rejects(rt.sendPrompt({message:"/goal resume --checkpoint "+stale}),/暂停目标/);
      await approve(true,"What was the last change?");
      await waitUntil(()=>mock.requests.length===9 && !rt.isBusy);
      assert.ok(!JSON.stringify(mock.requests[8].messages.filter(m=>m.role==="system")).includes("Active Objective:"));
      const resume = "/goal resume --checkpoint " + paused().checkpoint;
      await assert.rejects(approve(false,resume),/取消/);
      assert.equal(mock.requests.length,9);
      assert.equal(execution.view().reservedUsd,0);
      await approve(true,resume);
      await waitUntil(()=>mock.requests.length===steps.length && !rt.isBusy);
      await assert.rejects(rt.sendPrompt({message:resume}),/暂停目标/);
      assert.ok(!paused());
      assert.ok(JSON.stringify(mock.requests[9].messages.at(-1)).includes("npm test --silent"));
      assert.ok(JSON.stringify(mock.requests[10].messages.at(-1)).includes("Missing successful"));
    }
    await waitUntil(()=>mock.requests.length>=steps.length && !rt.isBusy);
    const elapsedMs=Math.round(performance.now()-started);
    const snapshot=rt.getSnapshot();
    assert.equal(mock.requests.length,steps.length);
    assert.ok(!mock.requests[0].tools.some(t=>["bash","write","edit"].includes(t.function.name)));
    assert.ok(["bash","edit","write"].every(name=>mock.requests[3].tools.some(t=>t.function.name===name)));
    const handoff=mock.requests[3].messages.findLast(m=>m.role==="user").content;
    for (const text of ["Preserve exported signatures","target.mjs","npm test --silent","Keep existing behavior"]) {
      assert.ok(JSON.stringify(handoff).includes(text));
    }
    const entries=readFileSync(snapshot.sessionFile,"utf8").trim().split("\n").map(l=>JSON.parse(l));
    const goals=entries.filter(e=>e.customType==="pi-studio-goal-state").map(e=>e.data.status);
    if (decline) assert.ok(snapshot.extensionStatuses["pi-studio-goal-recovery"]);
    if (mode==="late") {
      assert.equal(existsSync(join(cwd,"late.txt")),false,"a model write ran after manual rejection");
      assert.match(JSON.stringify(mock.requests.at(-1).messages.at(-1)),/Goal already settled/);
    }
    if (mode==="accept" || drift) {
      const receipt = {commands:1,manual:manual?1:0,requirements:1,repairs:1,reviewed:1,outside:0,partial:false};
      assert.deepEqual(entries.findLast(e=>e.customType==="pi-studio-goal-state").data.acceptance,receipt);
      assert.deepEqual(snapshot.turns.flatMap(t=>t.toolCalls).at(-1).goalAcceptance,receipt);
    }
    if (drift) {
      const rejected = JSON.stringify(mock.requests[7].messages.at(-1));
      assert.match(rejected,/stale after changes/);
      assert.match(rejected,/Affected requirement numbers: 1/);
    }
    assert.deepEqual(goals,decline?["running","blocked"]:recovery?["running","blocked","running","completed"]:goal?["running","completed"]:[]);
    const tools=snapshot.turns.flatMap(t=>t.toolCalls);
    assert.deepEqual(tools.filter(c=>c.toolName==="bash").map(c=>c.status),recovery||drift?["error","completed","completed"]:[masked?"completed":"error","completed"]);
    assert.equal(tools.filter(c=>c.toolName==="edit").length,1);
    if (masked) assert.match(tools.find(c=>c.toolName==="bash").previewText,/1 failed/);
    if (premature) assert.ok(tools.find(c=>c.toolName==="goal_complete").previewText.includes("Missing successful"));
    assert.equal(readFileSync(target,"utf8"),drift?clean+extra:clean);
    assert.match(execFileSync(process.execPath,["verify.mjs"],{cwd,encoding:"utf8"}),/VERIFIED regression/);
    assert.equal(execution.view().reservedUsd,0);
    assert.equal(rt.executionView().last.calls,steps.length-(recovery?9:3));
    if (mode==="accept" || drift) {
      assert.equal(await rt.reloadForConfigChange(),"reloaded");
      assert.deepEqual(rt.getSnapshot().turns.flatMap(t=>t.toolCalls).at(-1).goalAcceptance,
        {commands:1,manual:manual?1:0,requirements:1,repairs:1,reviewed:1,outside:0,partial:false});
    }
    const post=mock.requests.slice(recovery?9:3);
    const stable=post.every((r,i)=>i===0 || JSON.stringify(r.messages.slice(0,post[i-1].messages.length))===JSON.stringify(post[i-1].messages));
    assert.ok(stable);
    return {task,mode,requests:mock.requests.length,tools:tools.length,elapsedMs,stable,
      bytes:mock.requests.reduce((n,r)=>n+Buffer.byteLength(JSON.stringify(r)),0)};
  } finally {
    await rt.shutdown();
    await mock.close();
    rmSync(root,{recursive:true,force:true});
  }
}

for(const mode of process.argv.includes("--interruptions") ? interruptions : process.argv.includes("--quality") ? qualityModes : process.argv.includes("--trust") ? ["trust"] : process.argv.includes("--late") ? ["late"] : process.argv.includes("--resume") ? ["resume"] : process.argv.includes("--masked") ? ["masked"] : process.argv.includes("--audit") ? ["drift","accept","decline"] : ["goal","normal","premature","noRun","resume","masked","drift","accept","decline","late"]) {
  for (const task of tasks.slice(0,process.argv.includes("--matrix")?tasks.length:1)) {
    console.log(JSON.stringify(await run(task,mode)));
  }
}
