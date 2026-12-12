// Run after npm run build. Real Pi and workspace, scripted loopback responses, no model account.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from "node:fs";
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

// Mutate a disposable copy of a compiled Studio module. The original code is the repair oracle.
const tasks = [
  ["cache","execution","usage.cacheRead / total","usage.input / total",
    "assert.equal(m.cacheRate({input:10,cacheRead:80,cacheWrite:10}),0.8)"],
  ["pricing","execution","cost.output > 0","cost.output >= 0",
    "assert.equal(m.hasPrice({input:1,output:0,cacheRead:0,cacheWrite:0}),false)"],
  ["history","active-branch","return branch.reverse()","return branch",
    'assert.equal(m.activeBranch([{id:"a"},{id:"b",parentId:"a"}],"b")[0].id,"a")'],
  ["models","model-scope",'rawPattern.trim().replace(THINKING_SUFFIX_RE, "")','rawPattern.trim()',
    'assert.equal(m.stripThinkingSuffix(" a:high "),"a")'],
  ["images","generated-images","png|jpg|webp","png|jpg",
    'assert.ok(m.isGeneratedImagePath(".pi-studio-images/01234567-0123-0123-0123-0123456789ab.webp"))'],
  ["layout","local-review","390, 768, 1366, 1920","390, 1366, 1920",
    "assert.ok(m.REVIEW_WIDTHS.includes(768))"]
];
const logs = {
  small:'console.log("checking module");',
  unique:'for(let i=0;i<640;i++) console.log("Building fixture: unique module "+i);',
  repeated:'for(let i=0;i<640;i++) console.log("Building fixture: unchanged module");',
  warnings:'for(let i=0;i<640;i++) console.log("WARN: preserve repeated diagnostics");'
};

async function run([task,moduleName,good,bad,test],profile,fold) {
  const clean = readFileSync(join(dist,"shared",moduleName+".js"),"utf8");
  assert.equal(clean.split(good).length,2,task+" fixture is stale");
  const root = realpathSync(mkdtempSync(join(tmpdir(),"pi-context-")));
  const cwd = join(root,"fixture");
  const agentDir = join(root,"agent");
  const sessionDir = join(root,"sessions");
  const plan = new Map([
    ["Reproduce", {name:"bash",args:{command:"npm test --silent"}}],
    ["Repair", {name:"edit",args:{path:"target.mjs",oldText:bad,newText:good}}],
    ["Verify", {name:"bash",args:{command:"npm test --silent"}}]
  ]);
  const mock = await startMockOpenAiServer({toolFor:prompt=>plan.get(prompt)});
  const execution = new ExecutionPolicy();
  const rt = new SessionRuntime({sessionKey:"test",projectId:"fixture",projectName:"fixture",
    piBin:"pi", agentDir,cwd,sessionDir,execution,offline:true});
  try {
    for (const dir of [cwd,agentDir,sessionDir]) mkdirSync(dir);
    writeFileSync(join(cwd,"package.json"),JSON.stringify({private:true,scripts:{test:"node verify.mjs"}}));
    writeFileSync(join(cwd,"target.mjs"),clean.replace(good,bad));
    writeFileSync(join(cwd,"verify.mjs"),[
      'import * as m from "./target.mjs";',
      'import assert from "node:assert/strict";',
      'console.log("BEGIN local regression");',
      logs[profile],
      'console.log("CHECKPOINT evidence");',
      test,
      'console.log("VERIFIED regression");'
    ].join("\n"));
    writeFileSync(join(agentDir,"settings.json"),JSON.stringify({defaultProvider:"local-mock",defaultModel:"mock-gpt"}));
    writeFileSync(join(agentDir,"models.json"),JSON.stringify({providers:{
      "local-mock":{baseUrl:mock.baseUrl,apiKey:"mock-local-key",api:"openai-completions",
        models:[{id:"mock-gpt",name:"Mock GPT",input:["text"],contextWindow:128000,maxTokens:4096}]}
    }}));
    rt.configureExecution({...execution.view(),foldToolLogs:fold});
    await rt.ensureStarted();
    assert.equal(rt.getSnapshot().model?.provider,"local-mock");
    await rt.setPermissionMode("standard");
    const started=performance.now();
    for(const message of [...plan.keys(),"Follow-up"]) {
      await rt.sendPrompt({message});
      const deadline=Date.now()+12000;
      while(rt.isBusy && Date.now()<deadline) await wait(30);
      assert.equal(rt.isBusy,false);
      assert.equal(rt.getSnapshot().turns.at(-1)?.status,"completed");
    }
    const elapsedMs=Math.round(performance.now()-started);
    const requests=mock.requests;
    const tools=requests.map(r=>JSON.stringify(r.tools));
    const systems=requests.map(r=>JSON.stringify(r.messages.filter(m=>["system","developer"].includes(m.role))));
    const payloads=requests.map(r=>r.messages.filter(m=>m.role==="tool").map(m=>String(m.content)));
    const records=payloads.at(-1);
    const summary={requests:requests.length,elapsedMs,systemBytes:systems.map(s=>Buffer.byteLength(s)),
      sameSystem:systems.every(s=>s===systems[0]),sameTools:tools.every(s=>s===tools[0]),
      toolBytes:records.map(s=>Buffer.byteLength(s)),
      toolBytesAcrossRequests:payloads.flat().reduce((n,s)=>n+Buffer.byteLength(s),0),
      requestBytes:requests.reduce((n,r)=>n+Buffer.byteLength(JSON.stringify(r)),0),
      prefixStable:requests.slice(1).every((r,i)=>JSON.stringify(r.messages.slice(0,requests[i].messages.length))===JSON.stringify(requests[i].messages))};
    assert.equal(requests.length,7);
    assert.ok(summary.sameTools && summary.sameSystem && summary.prefixStable);
    assert.ok(records[0].includes("AssertionError") && records[0].includes("CHECKPOINT evidence"));
    assert.ok(records[2].includes("VERIFIED regression"));
    assert.equal(readFileSync(join(cwd,"target.mjs"),"utf8"),clean);
    assert.match(execFileSync(process.execPath,["verify.mjs"],{cwd,encoding:"utf8"}),/VERIFIED regression/);
    assert.deepEqual(rt.getSnapshot().turns.slice(0,3).map(t=>t.toolCalls[0]?.status),["error","completed","completed"]);
    for (let i=0;i<60 && !rt.getSnapshot().turns.at(-1)?.contextReuse;i++) await wait(30);
    const context=rt.getSnapshot().turns.map(t=>t.contextReuse);
    const expected = fold && profile==="repeated";
    assert.equal(context.at(-1)?.repeats,expected ? 1278 : 0);
    assert.equal(context.at(-1)?.systemChanged,false);
    assert.equal(context.at(-1)?.toolsChanged,false);
    assert.equal(records[2].includes("[Pi Studio: previous line"),expected);
    const native=readFileSync(rt.getSnapshot().sessionFile,"utf8");
    assert.ok(!native.includes("[Pi Studio: previous line"));
    if (profile==="repeated") assert.ok(native.split("Building fixture: unchanged module").length >= 1281);
    return {...summary,fold,task,profile,removedBytes:context.reduce((n,c)=>n+(c?.bytes??0),0)};
  } finally {
    await rt.shutdown();
    await mock.close();
    rmSync(root,{recursive:true,force:true});
  }
}

const matrix = process.argv.includes("--matrix");
let n=0;
for (const task of matrix ? tasks : tasks.slice(0,1)) {
  for (const profile of matrix ? Object.keys(logs) : ["repeated"]) {
    const pair = [];
    for (const fold of n++ % 2 ? [true,false] : [false,true]) pair.push(await run(task,profile,fold));
    const before=pair.find(r=>!r.fold), after=pair.find(r=>r.fold);
    if (profile==="repeated") {
      assert.ok(after.toolBytesAcrossRequests < before.toolBytesAcrossRequests/5);
      assert.equal(before.toolBytesAcrossRequests-after.toolBytesAcrossRequests,after.removedBytes);
    } else assert.deepEqual(after.toolBytes,before.toolBytes);
    console.log(JSON.stringify({before,after}));
  }
}
