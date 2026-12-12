import { afterEach, expect, it, vi } from "vitest";
import { Buffer } from "node:buffer";
import { createLogFolder, foldLog, observeContext } from "../../extensions/context-reuse.mjs";
import { TurnAggregator } from "../../src/server/turn-aggregator.js";

afterEach(() => vi.unstubAllEnvs());

const line = "Bundling step · 正在生成资源";
const raw = ["starting",...Array(160).fill(line),"AssertionError: bad result","Tests 1 failed",""].join("\r\n");
function messages(command = "npm run build", text = raw) {
  return [
    {role:"assistant",content:[{type:"toolCall",id:"same",name:"bash",arguments:{command}}]},
    {role:"toolResult",toolName:"bash",toolCallId:"same",isError:true,content:[{type:"text",text}]}
  ];
}

it("keeps the first and final diagnostics, exact count, CRLF, original error and original message", () => {
  const input = messages();
  const copy = structuredClone(input);
  const result = createLogFolder()(input)!;
  const expected = "starting\r\n"+line+"\r\n[Pi Studio: previous line repeated 159 more times]\r\nAssertionError: bad result\r\nTests 1 failed\r\n";
  expect(result.repeats).toBe(159);
  expect(result.bytes).toBe(Buffer.byteLength(raw)-Buffer.byteLength(expected));
  expect(result.messages[1]).toMatchObject({isError:true,content:[{type:"text",text:expected}]});
  expect(result.messages[0]).toBe(input[0]);
  expect(input).toEqual(copy);
  expect(foldLog(expected)).toBeUndefined();
});

it("does not touch file reads, compound commands, mixed content, user messages or repeated diagnostics", () => {
  const fold = createLogFolder();
  for (const command of ["cat notes","npm test; cat file","npm run build | tee log","pytest\ncat file","echo npm test"]) {
    expect(fold(messages(command))).toBeUndefined();
  }
  const mixed = messages();
  mixed[1].content.push({type:"image",text:"payload"});
  expect(fold(mixed)).toBeUndefined();
  expect(fold(messages().slice(1))).toBeUndefined();
  expect(fold([{role:"user",content:raw}])).toBeUndefined();
  for (const text of ["FAILURE sample", "WARN: unstable", "Tests 1 passed","AssertionError: failed","AssertionError: mismatch","Traceback: details","错误信息"]) {
    expect(foldLog((text+"\n").repeat(600))).toBeUndefined();
  }
  expect(foldLog("x\n".repeat(140000))).toBeUndefined();
});

it("preserves a growing history prefix and never trusts reused call IDs or cached contents after edits", () => {
  const fold = createLogFolder();
  const first = fold(messages())!;
  const changed = messages("npm test",raw.replace("bad result","new evidence"));
  const joined = fold([...messages(),...changed])!;
  expect(joined.messages.slice(0,2)).toEqual(first.messages);
  expect(joined.repeats).toBe(318);
  expect(JSON.stringify(joined.messages[3])).toContain("new evidence");
  expect(fold([...messages("read"),...messages("cat data")])).toBeUndefined();
});

function read(path="src/file.ts", text=raw, extra={}) {
  return [
    {role:"assistant",content:[{type:"toolCall",id:"read",name:"read",arguments:{path,...extra}}]},
    {role:"toolResult",toolName:"read",toolCallId:"read",isError:false,content:[{type:"text",text}]}
  ];
}

it("references identical complete reads only in the visible prefix and keeps the native transcript intact", () => {
  const fold = createLogFolder();
  const input = [...read(),...read(),...read()];
  const original = structuredClone(input);
  expect(fold(input)).toBeUndefined();
  const enabled = {reads:true,logs:false};
  const result = fold(input,enabled)!;
  expect(result.readReferences).toBe(2);
  expect(result.repeats).toBe(0);
  expect(result.messages[1]).toBe(input[1]);
  expect(result.messages[3].content[0].text).toContain("identical read");
  expect(result.messages[5].content).toEqual(result.messages[3].content);
  expect(result.bytes).toBe(2*(Buffer.byteLength(raw)-Buffer.byteLength(result.messages[3].content[0].text)));
  expect(fold([...input,...read("new.ts")],enabled)?.messages.slice(0,input.length)).toEqual(result.messages);
  expect(fold(input.slice(4),enabled)).toBeUndefined();
  expect(fold([...input,...messages()],{reads:true})?.repeats).toBe(159);
  expect(input).toEqual(original);
});

it("preserves Pi continuation offsets and rejects ambiguous calls and different ranges", () => {
  const fold = createLogFolder();
  const note = "\n\n[400 more lines in file. Use offset=201 to continue.]";
  const range = (offset=1,limit=200) => read(undefined,raw+note,{offset,limit});
  const projected = fold([...range(),...range()],{reads:true})!;
  expect(projected.readReferences).toBe(1);
  expect(JSON.stringify(projected.messages[3])).toContain("Use offset=201 to continue.");
  for (const other of [range(2),range(1,201),range(0),read(undefined,raw+note,{limit:200})]) {
    expect(fold([...range(),...other],{reads:true})).toBeUndefined();
  }
  expect(fold([...range(),range()[0],...range()],{reads:true})).toBeUndefined();
});

it("references only verified overlapping lines, retaining adjacent text, offsets and the unmodified prefix", () => {
  const fold = createLogFolder();
  const lines = Array.from({length:300},(_,i)=>"code "+(i+1)+" x".repeat(30));
  const segment = (offset:number,limit:number,change=false) => {
    const text = lines.slice(offset-1,offset-1+limit).join("\n");
    return read("source",change?text.replace("code 90 ","code XX "):text,{offset,limit});
  };
  const first=segment(51,100);
  const next=segment(1,200);
  const result=fold([...first,...next],{reads:true})!;
  const text = JSON.stringify(result.messages[3]);
  expect(text).toContain("lines 51-150");
  expect(text).toContain("code 50 ");
  expect(text).toContain("code 151 ");
  expect(text).not.toContain("code 90 ");
  expect(result.bytes).toBeGreaterThan(1024);
  expect(fold([...first,...segment(1,200,true)],{reads:true})).toBeUndefined();
  expect(fold([...first,...segment(150,100)],{reads:true})).toBeUndefined();
  const grown=fold([...first,...next,...segment(101,100)],{reads:true})!;
  expect(grown.readReferences).toBe(1);
  expect(grown.messages.slice(0,4)).toEqual(result.messages);
  expect(fold([...next,...first],{reads:true})?.readReferences).toBe(1);
  expect(fold([...first,...next])).toBeUndefined();
});

it("reuses interleaved windows only while the complete originals are still visible", () => {
  const fold = createLogFolder();
  const window = (offset:number,label="original") => read("a.ts",
    Array.from({length:100},(_,i)=>label+" "+(offset+i)+" "+ "x".repeat(30)).join("\n"),{offset,limit:100});
  const a=window(1), b=window(101), c=window(201);
  const enabled={reads:true,logs:false};
  const input=[...a,...b,...c,...a,...b];
  const result=fold(input,enabled)!;
  expect(result.readReferences).toBe(2);
  expect(result.messages.slice(0,6)).toEqual(input.slice(0,6));
  expect(fold(input.slice(4),enabled)).toBeUndefined();
  expect(fold([...a,...b,...window(1,"edited"),...a],enabled)).toBeUndefined();
  expect(fold([...a,...b,...window(51,"edited"),...a],enabled)).toBeUndefined();
  expect(fold([...a,...b,...c,...window(301),...window(401),...a],enabled)).toBeUndefined();
  const failed=[c[0],{...c[1],isError:true}];
  expect(fold([...a,...b,...failed,...a],enabled)).toBeUndefined();
  expect(fold(input,{reads:false})).toBeUndefined();
});

it("checks every intersecting window, retains gaps and never chains partial references",()=>{
  const fold = createLogFolder();
  const lines=Array.from({length:300},(_,i)=>("line "+(i+1)+" "+"x".repeat(42)));
  const range=(offset:number,limit:number,changed=0) => read("sample.ts",
    lines.slice(offset-1,offset+limit-1).map((line,i)=>offset+i===changed?"changed":line).join("\n"),{offset,limit});
  const prefix=[...range(161,60),...range(21,60)];
  const combined=[...prefix,...range(1,240)];
  const result=fold(combined,{reads:true})!;
  const text=result.messages[5].content[0].text;
  expect(text.split("\n").filter((line:string)=>!line.startsWith("[Pi Studio:"))).toEqual([
    ...lines.slice(0,20),...lines.slice(80,160),...lines.slice(220,240)]);
  expect(text).toMatch(/lines 21-80[\s\S]+lines 161-220/);
  for(const changed of [21,80,161,220]) expect(fold([...prefix,...range(1,240,changed)],{reads:true})).toBeUndefined();
  const grown=fold([...combined,...range(1,240)],{reads:true})!;
  expect(grown.readReferences).toBe(1);
  expect(grown.messages.slice(0,6)).toEqual(result.messages);
  expect(fold(combined.slice(4),{reads:true})).toBeUndefined();
});

it("never points past changes, failed reads, different ranges or mixed results", () => {
  const fold = createLogFolder();
  const bad = (fields:object) => [read()[0],{...read()[1],...fields}];
  for (const middle of [
    read(undefined,raw.replace("starting","finished")),read(undefined,"small"),
    read(undefined,raw,{offset:1}),read(undefined,raw,{limit:40}),
    bad({isError:true}),bad({details:{truncation:{truncated:true}}}),bad({toolCallId:"missing"}),
    bad({content:[{type:"image",data:raw}]}),bad({content:[{type:"text",text:raw},{type:"text",text:"note"}]})
  ]) expect(fold([...read(),...middle,...read()],{reads:true})).toBeUndefined();
  expect(fold([...read(),...read("other/file.ts")],{reads:true})).toBeUndefined();
  expect(fold([...read(),read()[1]],{reads:true})).toBeUndefined();
});

it("emits only comparison flags across requests and forgets previous signatures on session changes", () => {
  vi.stubEnv("PI_STUDIO_LOG_FOLDING", undefined);
  const handlers = new Map<string,(...args: unknown[]) => unknown>();
  const finish = observeContext({on:(key:string,callback:(...args: unknown[]) => unknown)=>handlers.set(key,callback)});
  const send = (instructions:string, tools:string[],model="a") => {
    handlers.get("turn_start")!();
    expect(handlers.get("context")!({messages:messages()})).toBeUndefined();
    handlers.get("before_provider_request")!({payload:{instructions,tools,model}},{model:{provider:"fixture"}});
    return finish({});
  };
  expect(send("private text",["tool1"])).toBeUndefined();
  expect(send("private text",["tool1"])).toEqual({modelChanged:false,toolsChanged:false,systemChanged:false});
  expect(send("updated",["tool1"])).toEqual({modelChanged:false,toolsChanged:false,systemChanged:true});
  expect(send("updated",["tool2"],"b")).toEqual({modelChanged:true,toolsChanged:true,systemChanged:false});
  handlers.get("session_switch")!();
  expect(send("private text",["tool1"])).toBeUndefined();
});

it("reconstructs only validated context counters from the matching native reply", () => {
  const agg = new TurnAggregator();
  const user = {role:"user",timestamp:100,content:"run checks"};
  const msg = {role:"assistant",provider:"test",model:"a",timestamp:200,usage:{output:10},content:"done"};
  agg.loadFromAgentMessages([user,msg]);
  const use = (context: unknown) => agg.syncBranchEntries([
    {type:"message",id:"u",message:user},
    {type:"message",id:"a",parentId:"u",message:msg},
    {type:"custom",customType:"pi-studio:reply-timing",id:"t",parentId:"a",
      data:{version:1,messageEntryId:"a",llmMs:200,context}}
  ],"t");
  use({bytes:4096,repeats:64,systemChanged:false,toolsChanged:true,modelChanged:false,raw:"forbidden"});
  expect(agg.lastTurn?.contextReuse).toEqual({bytes:4096,repeats:64,comparisons:1,modelChanged:false,systemChanged:false,toolsChanged:true});
  use({bytes:4200,readReferences:2});
  expect(agg.lastTurn?.contextReuse).toMatchObject({bytes:4200,repeats:0,readReferences:2});
  use({bytes:4200,readReferences:-2});
  expect(agg.lastTurn?.contextReuse).toBeUndefined();
  use({bytes:1,repeats:120});
  expect(agg.lastTurn?.contextReuse).toBeUndefined();
});
