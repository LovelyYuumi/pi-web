// Run after npm run build. Real Pi and workspace, scripted loopback responses, no model account.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";

const dist = resolve("dist");
const {SessionRuntime} = await import(pathToFileURL(join(dist,"server/session-runtime.js")).href);
const {ExecutionPolicy} = await import(pathToFileURL(join(dist,"server/execution-policy.js")).href);

const original = "START\n" + "export const sample = '中文';\n".repeat(480) + "END";
const updated = original.replace("START","FRESH");
const marker = "[Pi Studio: identical read";
async function replay(reuseFileReads, {goal = false, range = false} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"pi-reads-")));
  const cwd = join(root,"fixture");
  const agentDir = join(root,"agent");
  const sessionDir = join(root,"sessions");
  const file = join(cwd,"data.txt");
  const mock = await startMockOpenAiServer({toolFor:() => {
    const step = Math.floor((mock.requests.length-1)/2);
    return {name:"read",args:{path:goal ? "absent-"+(step%2)+".txt" : "data.txt",
      ...(range ? {offset:1,limit:200} : {})}};
  }});
  const execution = new ExecutionPolicy();
  const rt = new SessionRuntime({sessionKey:"test",projectId:"fixture",projectName:"fixture",
    piBin:"pi", agentDir,cwd,sessionDir,execution,offline:true});
  try {
    for (const dir of [cwd,agentDir,sessionDir]) mkdirSync(dir);
    writeFileSync(join(agentDir,"settings.json"),JSON.stringify({defaultProvider:"local-mock",defaultModel:"mock-gpt"}));
    writeFileSync(join(agentDir,"models.json"),JSON.stringify({providers:{
      "local-mock":{baseUrl:mock.baseUrl,apiKey:"mock-local-key",api:"openai-completions",
        models:[{id:"mock-gpt",name:"Mock GPT",input:["text"],contextWindow:128000,maxTokens:4096}]}
    }}));
    rt.configureExecution({...execution.view(),reuseFileReads});
    await rt.ensureStarted();
    assert.equal(rt.getSnapshot().model?.provider,"local-mock");
    await rt.setPermissionMode("standard");
    if (goal) {
      await rt.sendPrompt({message:"/goal --max-rounds 12 Test the missing files"});
      const deadline=Date.now()+12000;
      while (Date.now()<deadline) {
        await wait(40);
        const filePath=rt.getSnapshot().sessionFile;
        if (!filePath || rt.isBusy) continue;
        const state = readFileSync(filePath,"utf8").trim().split("\n").map(line=>JSON.parse(line))
          .findLast(entry=>entry.customType==="pi-studio-goal-state")?.data;
        if (!state || state.active) continue;
        assert.equal(state.status,"blocked");
        assert.equal(state.round,7);
        assert.equal(mock.requests.length,14);
        return {rounds:state.round, status:state.status, requests:mock.requests.length};
      }
      throw new Error("Goal did not pause. Calls: " + mock.requests.length);
    }
    const started=performance.now();
    for (const [index,text] of [original,original,original,updated,updated,original,null,original].entries()) {
      if (text) writeFileSync(file,text);
      else rmSync(file);
      const message = "Inspect " + index;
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
    assert.equal(requests.length,16);
    assert.ok(summary.sameTools && summary.sameSystem && summary.prefixStable);
    const expected = reuseFileReads ? [1,2,4] : [];
    const native = readFileSync(rt.getSnapshot().sessionFile,"utf8").trim().split("\n")
      .map(line=>JSON.parse(line).message).filter(m=>m?.role==="toolResult");
    assert.equal(native.length,8);
    assert.equal(native[6].isError,true);
    for (const i of [0,1,2,3,4,5,7]) {
      const contents = i===3 || i===4 ? updated : original;
      const full = native[i].content[0].text;
      if (range) {
        assert.ok(full.startsWith(contents.split("\n").slice(0,200).join("\n")));
        assert.ok(full.endsWith("[282 more lines in file. Use offset=201 to continue.]"));
        assert.ok(records[i].endsWith("[282 more lines in file. Use offset=201 to continue.]"));
      } else assert.equal(full,contents);
      if (expected.includes(i)) assert.ok(records[i].startsWith(marker), "missing marker at " + i);
      else assert.equal(records[i]===full,true,"changed file at " + i);
    }
    assert.ok(!records[6].includes(marker));
    for (let i=0;i<60 && !rt.getSnapshot().turns.at(-1)?.contextReuse;i++) await wait(30);
    const turns = rt.getSnapshot().turns;
    assert.equal(turns.length,8);
    assert.equal(turns[6].toolCalls[0].status,"error");
    const references=turns.reduce((n,t)=>n+(t.contextReuse?.readReferences??0),0);
    const bytes=turns.reduce((n,t)=>n+(t.contextReuse?.bytes??0),0);
    assert.equal(references,payloads.flat().filter(s=>s.startsWith(marker)).length);
    return {...summary,reuseFileReads,references,bytes};
  } finally {
    await rt.shutdown();
    await mock.close();
    rmSync(root,{recursive:true,force:true});
  }
}

const before=await replay(false);
const after=await replay(true);
assert.equal(before.toolBytesAcrossRequests-after.toolBytesAcrossRequests,after.bytes);
const range = {before:await replay(false,{range:true}),after:await replay(true,{range:true})};
assert.equal(range.before.toolBytesAcrossRequests-range.after.toolBytesAcrossRequests,range.after.bytes);
const goal = await replay(true,{goal:true});
console.log(JSON.stringify({before,after,range,goal}));
