// Run after npm run build. Real Pi and workspace, scripted loopback responses, no model account.
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { setTimeout as wait } from "node:timers/promises";
import assert from "node:assert/strict";
import { startMockOpenAiServer } from "./fixtures/mock-openai.mjs";

const baseline = process.argv[2];
const dist = resolve(baseline || "dist");
const {SessionRuntime} = await import(pathToFileURL(join(dist,"server/session-runtime.js")).href);
const {ExecutionPolicy} = await import(pathToFileURL(join(dist,"server/execution-policy.js")).href);

const original = "START\n" + "export const sample = '中文';\n".repeat(480) + "END";
const updated = original.replace("START","FRESH");
const marker = "[Pi Studio: identical read";
async function replay(reuseFileReads, {goal = false, range = false, overlap = false, interleaved = false, bridge = false} = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(),"pi-reads-")));
  const cwd = join(root,"fixture");
  const agentDir = join(root,"agent");
  const sessionDir = join(root,"sessions");
  const file = join(cwd,"data.txt");
  const offsetAt = i => {
    if ((interleaved || bridge) && i===1) return 201;
    if ((overlap && i===1) || (bridge && i===2)) return 101;
    return 1;
  };
  const mock = await startMockOpenAiServer({toolFor:() => {
    const step = Math.floor((mock.requests.length-1)/2);
    return {name:"read",args:{path:goal ? "absent-"+(step%2)+".txt" : "data.txt",
      ...(range ? {offset:offsetAt(step),limit:200} : {})}};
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
    const source = overlap || interleaved || bridge ? Array.from({length:482},(_,i)=>"export const line"+i+" = 'visible text';").join("\n") : original;
    const edited = overlap || interleaved || bridge ? source.replace("line110","lineXXX") : updated;
    const started=performance.now();
    for (const [index,text] of [source,source,source,edited,edited,source,null,source].entries()) {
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
    const expected = !reuseFileReads ? [] : bridge ? [4] : interleaved ? (baseline ? [4] : [2,4]) : overlap ? [1,4] : [1,2,4];
    const native = readFileSync(rt.getSnapshot().sessionFile,"utf8").trim().split("\n")
      .map(line=>JSON.parse(line).message).filter(m=>m?.role==="toolResult");
    assert.equal(native.length,8);
    assert.equal(native[6].isError,true);
    for (const i of [0,1,2,3,4,5,7]) {
      const contents = i===3 || i===4 ? edited : source;
      const full = native[i].content[0].text;
      if (range) {
        const start = offsetAt(i)-1;
        const note = "["+(282-start)+" more lines in file. Use offset="+(201+start)+" to continue.]";
        const lines = contents.split("\n").slice(start,start+200);
        assert.ok(full.startsWith(lines.join("\n")));
        assert.ok(full.endsWith(note) && records[i].endsWith(note));
        if (bridge && i===2 && reuseFileReads) {
          const notes = records[i].split("\n");
          if (baseline) assert.equal(notes.slice(0,100).join("\n"),lines.slice(0,100).join("\n"));
          else assert.ok(notes[0].startsWith("[Pi Studio: lines 101-200 "));
          assert.ok(notes[baseline?100:1].startsWith("[Pi Studio: lines 201-300 "));
          continue;
        }
        if (overlap && start && reuseFileReads) {
          assert.ok(records[i].startsWith("[Pi Studio: lines 101-200 "));
          assert.equal(records[i].split("\n").slice(1,101).join("\n"),lines.slice(100).join("\n"));
          continue;
        }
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
    assert.equal(references,payloads.flat().filter(s=>s.includes("[Pi Studio:")).length);
    return {...summary,reuseFileReads,references,bytes};
  } finally {
    await rt.shutdown();
    await mock.close();
    rmSync(root,{recursive:true,force:true});
  }
}

async function compare(options={}) {
  const before = await replay(false,options);
  const after = await replay(true,options);
  assert.equal(before.toolBytesAcrossRequests-after.toolBytesAcrossRequests,after.bytes);
  return {before,after};
}

if (process.env.PI_STUDIO_BRIDGE_READS === "1") {
  console.log(JSON.stringify(await compare({range:true,bridge:true})));
} else {
  const {before,after} = await compare();
  const range = await compare({range:true});
  const overlap = await compare({range:true,overlap:true});
  const interleaved = await compare({range:true,interleaved:true});
  const bridge = baseline ? undefined : await compare({range:true,bridge:true});
  const goal = await replay(true,{goal:true});
  console.log(JSON.stringify({before,after,range,overlap,interleaved,bridge,goal}));
}
