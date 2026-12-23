import { addCacheUsage, cacheRate } from "../../src/shared/execution.js";
import { EventEmitter } from "node:events";
import type { PiRpcProcess } from "../../src/pi/rpc-process.js";
import { it, expect, afterEach, describe } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionPolicy, endpointStamp, type RouteRequest } from "../../src/server/execution-policy.js";
import { sessionCostUsd } from "../../src/server/automation-scheduler.js";
import { activeBranch } from "../../src/shared/active-branch.js";
import { modelKey } from "../../src/shared/model-scope.js";
import { sanitizeModelInfo } from "../../src/shared/types.js";

const price = { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1 };
const a = sanitizeModelInfo({ id: "a", provider: "example", input: ["image","text"], reasoning: true, cost: price })!;
const b = sanitizeModelInfo({ id: "b", provider: "example", cost: { ...price, input: .1, output: .5 } })!;
const c = sanitizeModelInfo({ id: "a", provider: "custom" })!;
const models = [a,b,c];
const endpoints = new Map(models.map(m => [modelKey(m),endpointStamp(m)]));
const request: RouteRequest = { models, endpoints, current: a, text: "test", context: 500, images: 0, complex: false };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive:true, force:true }); });

describe("cost-aware execution", () => {
  it("weights cache reads by input volume and excludes output, missing data and malformed samples", () => {
    const first = addCacheUsage(undefined,{input:0,cacheRead:90,cacheWrite:10,output:1000});
    const second = addCacheUsage(first,{input:900,cacheRead:0,cacheWrite:0});
    expect(cacheRate(first!)).toBe(.9);
    expect(cacheRate(second!)).toBe(.09);
    expect(second?.lastRead).toBe(0);
    for (const input of [-1,NaN,Infinity,undefined,0]) expect(addCacheUsage(first,{input,cacheRead:0,cacheWrite:0})).toBeUndefined();
    expect(addCacheUsage(first,{input:40})).toBeUndefined();
  });

  it("compares a warm prefix to cold alternatives but always reserves the cold price", () => {
    const policy = new ExecutionPolicy();
    const alternative = {...b,cost:{...price,input:.65,cacheWrite:.65}};
    const list = [a,alternative];
    policy.update({...policy.view(),pool:list.map(modelKey),allowPaid:true,mode:"economy"},list,endpoints);
    const cold = {...request,models:list,context:40000};
    const cache = {observedAt:Date.now(),endpoint:endpoints.get(modelKey(a))!,read:39000,rate:.975};
    const warm = {...cold,cache};
    expect(policy.route(cold).model).toBe(alternative);
    expect(policy.route(warm)).toMatchObject({model:a,cacheDecision:"reuse"});
    expect(policy.route(warm).estimate).toBe(policy.route({...cold,lock:modelKey(a)}).estimate);
    for (const patch of [{endpoint:"another"},{observedAt:Date.now()-301000},{read:0},{read:NaN},{rate:0.02},{rate:NaN}]) {
      expect(policy.route({...warm,cache:{...cache,...patch}}).model).toBe(alternative);
    }
    expect(policy.route({...warm,lock:modelKey(alternative)}).model).toBe(alternative);
    policy.update({...policy.view(),taskUsd:.03},list,endpoints);
    expect(policy.route(warm)).toMatchObject({model:alternative,cacheDecision:"switch"});
    expect(policy.decision(policy.route({...warm,lock:modelKey(a)}))).toBe("budget");
  });

  it("does not charge the write premium twice when ranking a warm prefix, but reserves the full price",()=>{
    const policy = new ExecutionPolicy();
    const current = {...a,cost:{...price,cacheWrite:1.6}};
    const alternative = {...b,cost:{...price,input:.65,cacheWrite:.65}};
    const list = [current,alternative];
    const pool = list.map(modelKey);
    policy.update({...policy.view(),pool,allowPaid:true,mode:"economy"},list,endpoints);
    const cold = {...request,current,models:list,context:48000};
    const cache = {observedAt:Date.now(),endpoint:endpoints.get(modelKey(current))!,rate:.96,read:46080};
    const warm = policy.route({...cold,cache});
    expect(warm.model).toBe(current);
    expect(policy.route(cold).model).toBe(alternative);
    expect(policy.route({...cold,cache:{...cache,rate:.25}}).model).toBe(alternative);
    const reservation = policy.reserve(warm);
    expect(policy.view().reservedUsd).toBeCloseTo((49002*1.6+2048)/1e6,8);
    policy.release(reservation);
    policy.update({...policy.view(),taskUsd:.04},list,endpoints);
    expect(policy.route({...cold,cache}).model).toBe(alternative);
  });

  it("blocks automatic repairs on exhausted or unknown capped costs and stale reservations",()=>{
    const policy=new ExecutionPolicy();
    policy.update({...policy.view(),pool:[modelKey(a)],allowPaid:true,taskUsd:1},models,endpoints);
    const route=policy.route(request);
    const task=policy.reserve(route);
    expect(policy.repairStopReason(task)).toBeUndefined();
    policy.record(task,{input:1000000});
    expect(policy.repairStopReason(task)).toBe("budget");
    policy.release(task);
    expect(policy.repairStopReason(task)).toBe("authorization");
    const unknown=policy.reserve(route);
    policy.record(unknown,{});
    expect(policy.repairStopReason(unknown)).toBe("unknown");
    policy.update({...policy.view(),pool:[]},models,endpoints);
    expect(policy.repairStopReason(unknown)).toBe("authorization");
    expect(policy.repairStopReason()).toBeUndefined();
    policy.release(unknown);
  });

  it("subtracts the write premium and never applies the comparison to the spend ledger", () => {
    const policy = new ExecutionPolicy();
    const priced = {...a,cost:{...price,cacheWrite:1.5}};
    policy.update({...policy.view(),pool:[modelKey(a)],allowPaid:true},[priced],endpoints);
    const allocation = policy.reserve(policy.route({...request,models:[priced]}));
    policy.record(allocation,{input:10,output:10,cacheRead:100,cacheWrite:300});
    expect(allocation.task.cacheDeltaUsd).toBeCloseTo(-60/1e6,9);
    expect(policy.view().spentUsd).toBeCloseTo(490/1e6,9);
    policy.record(allocation,{input:10,output:10,cacheRead:500,cacheWrite:0});
    expect(allocation.task.cacheDeltaUsd).toBeCloseTo(390/1e6,9);
    policy.record(allocation,{input:10,output:1});
    expect(allocation.task.cacheDeltaUsd).toBeUndefined();
    policy.release(allocation);
  });

  it("balances same-capability cold savings against the incumbent cache without changing model locks", () => {
    const policy = new ExecutionPolicy();
    const alt = {...b,reasoning:true,cost:{...price,input:.6,cacheWrite:.6}};
    const list = [a,alt];
    policy.update({...policy.view(),pool:list.map(modelKey),allowPaid:true},list,endpoints);
    const options = {...request,models:list,context:48000};
    const cache = {observedAt:Date.now(),endpoint:endpoints.get(modelKey(a))!,rate:.9,read:43200};
    expect(policy.route({...options,cache}).model).toBe(a);
    const weak = {...cache,rate:.05,read:2400};
    expect(policy.route({...options,cache:weak})).toMatchObject({model:alt,cacheDecision:"switch"});
    expect(policy.route({...options,cache:weak,complex:true}).model).toBe(a);
    expect(policy.route({...options,cache:weak,lock:modelKey(a)}).model).toBe(a);
    expect(policy.route(options).model).toBe(a);
  });

  it("avoids marginal speed switches on a warm cheaper prefix but allows a significant gain", () => {
    const options = {...request,context:48000,cache:{read:44000,rate:.92,observedAt:Date.now(),endpoint:endpoints.get(modelKey(a))!}};
    const alt = {...b,cost:{...price,input:.7,cacheWrite:.7}};
    const list = [a,alt];
    for (const [ms,selected] of [[950,a],[650,alt]] as const) {
      const policy = new ExecutionPolicy();
      policy.update({...policy.view(),pool:list.map(modelKey),allowPaid:true,mode:"speed"},list,endpoints);
      for (const model of [...list,...list]) {
        const allocation = policy.reserve(policy.route({...options,models:list,lock:modelKey(model)}));
        policy.record(allocation,{input:10,output:5});
        policy.release(allocation,{llmDurationMs:model===a?1000:ms,llmCallCount:1});
      }
      expect(policy.route({...options,models:list}).model).toBe(selected);
    }
  });

  it("keeps an empty pool manual, respects model locks, task capabilities and aliases", () => {
    const policy = new ExecutionPolicy();
    expect(policy.enabled).toBe(false);
    policy.update({...policy.view(), mode: "economy", pool: models.map(modelKey)},models,endpoints);
    expect(policy.route(request).model).toEqual(b);
    expect(policy.route({...request, images:1}).model).toEqual(a);
    expect(policy.route({...request, complex:true}).model).toEqual(a);
    expect(policy.route({...request, lock:"example/a"}).model).toEqual(a);
    expect(() => policy.route({...request,lock:"example/b",images:1})).toThrow();
    expect(() => policy.route({...request,endpoints:new Map()})).toThrow();
    expect(() => policy.route({...request,models:[{...a,supportsPiToolGuard:false}]})).toThrow();
  });

  it("deduplicates reservations, rechecks concurrent limits and persists only the estimated spend", () => {
    const root = mkdtempSync(join(tmpdir(), "piw-exec-"));
    roots.push(root);
    const policy = new ExecutionPolicy(root);
    policy.update({...policy.view(),pool:["example/b"],allowPaid:true,dailyUsd:.003},models,endpoints);
    const route = policy.route(request);
    const pending = policy.reserve(route);
    expect(policy.decision(route)).toBe("budget");
    expect(() => policy.reserve(route)).toThrow();
    policy.record(pending,{input:100,output:100});
    policy.release(pending);
    policy.release(pending);
    policy.record(pending,{input:100,output:100});
    expect(policy.decision(route)).toBeUndefined();
    expect(policy.view().reservedUsd).toBe(0);
    expect(new ExecutionPolicy(root).view().spentUsd).toBeCloseTo(0.00006,8);
  });

  it("does not treat missing or zero prices as free and invalidates stale choices", () => {
    const policy = new ExecutionPolicy();
    const saved = policy.view();
    policy.update({...saved,pool:["custom/a"],allowPaid:true},models,endpoints);
    expect(() => policy.update(saved,models,endpoints)).toThrow();
    const route = policy.route(request);
    expect(policy.decision(route)).toBe("unknown");
    expect(() => policy.reserve(route)).toThrow();
    const task = policy.reserve(route,"unknown");
    policy.record(task,{input:1500,output:50});
    expect(policy.view().unknown).toBe(1);
    policy.release(task);
    policy.update({...policy.view(),pool:[]},models,endpoints);
    expect(() => policy.reserve(route, "unknown")).toThrow();
  });

  it("excludes an exhausted verified window and ignores stale quota evidence", () => {
    const policy = new ExecutionPolicy();
    const sub = {...a,provider:"openai-codex"};
    const list = [sub,b];
    const map = new Map(list.map(m=>[modelKey(m),endpointStamp(m)]));
    const options = {...request,models:list,endpoints:map,current:sub};
    policy.update({...policy.view(),pool:list.map(modelKey)},list,map);
    const sample = (remainingPercent:number,stale=false) => policy.observeQuotas({live:[
      {providerId:sub.provider,category:"live",status:"ok",windows:[{id:"5h",label:"5h",remainingPercent}],fetchedAt:Date.now(),label:"Test",stale}
    ],localOnly:[],fetchedAt:Date.now(),offline:false});
    sample(50);
    expect(policy.route(options).subscription).toBe(true);
    sample(0);
    expect(policy.route(options).model).toEqual(b);
    sample(50,true);
    expect(policy.route(options).subscription).toBe(false);
    sample(50);
    const pending = policy.route(options);
    policy.observeQuotas();
    expect(() => policy.reserve(pending)).toThrow();
  });

  it("prefers an eligible model within budget before asking for a paid exception", () => {
    const policy = new ExecutionPolicy();
    policy.update({...policy.view(),pool:models.map(modelKey), taskUsd:0.0025,allowPaid:true},models,endpoints);
    expect(policy.route(request).model).toEqual(b);
    const locked = policy.route({...request, lock:modelKey(a)});
    expect(policy.decision(locked)).toBe("budget");
  });

  it("uses two completed samples per priced candidate and ignores fast failures and aborted tasks", () => {
    const policy = new ExecutionPolicy();
    policy.update({...policy.view(), mode:"speed", pool:models.map(modelKey), allowPaid:true}, models, endpoints);
    function finish(lock: string, elapsed: number, completed: boolean, calls = 1) {
      const task = policy.reserve(policy.route({...request, lock}));
      policy.record(task, {input:100, output:20});
      policy.release(task, completed ? { llmDurationMs: elapsed, llmCallCount: calls } : undefined);
    }
    for (let i = 0; i < 2; i++) {
      finish(modelKey(a), 2500, true);
      finish(modelKey(b), 5, false);
      finish(modelKey(b), 20, true, 2);
      finish(modelKey(b), Number.NaN, true);
    }
    expect(policy.route(request).model).toEqual(a);
    finish(modelKey(b), 500, true);
    expect(policy.route(request).model).toEqual(a);
    finish(modelKey(b), 510, true);
    expect(policy.route(request)).toMatchObject({model:b, reason:"speed"});
  });

  it("reads the auxiliary model only once when already selected and verifies the actual endpoint after a switch", async () => {
    const policy = new ExecutionPolicy();
    policy.update({...policy.view(),pool:[modelKey(a),modelKey(b)],allowPaid:true},models,endpoints);
    for (const mode of ["current","switch","stale","wrongEndpoint"]) {
      const commands:string[]=[];
      let changed = false;
      const rpc = Object.assign(new EventEmitter(), {
        async sendCommand({type}: {type:string}) {
          commands.push(type);
          if (type === "get_available_models") return {models};
          if (type === "set_model") { changed=true; return {}; }
          const selected = mode==="current" || mode==="wrongEndpoint" || (changed && mode!=="stale") ? b : a;
          return {model: mode==="wrongEndpoint" ? {...selected,baseUrl:"https://other.invalid"} : selected};
        }
      }) as unknown as PiRpcProcess;
      const route = policy.prepareAuxiliary(rpc,"test",modelKey(b));
      if (mode==="stale" || mode==="wrongEndpoint") await expect(route).rejects.toThrow("校验失败");
      else expect((await route)?.model.id).toBe(b.id);
      expect(commands).toEqual(["get_available_models","get_state",
        ...(mode==="switch" || mode==="stale" ? ["set_model","get_state"] : [])]);
      rpc.emit("exit");
      expect(policy.view().reservedUsd).toBe(0);
    }
  });

  it("counts paid children under a subscription parent and expires their permission with the parent", async () => {
    const policy = new ExecutionPolicy();
    const sub = {...a,provider:"openai-codex"};
    const list = [sub,b,c];
    const map = new Map(list.map(m => [modelKey(m),endpointStamp(m)]));
    policy.update({...policy.view(),pool:list.map(modelKey),allowPaid:true},list,map);
    policy.observeQuotas({live:[
      {providerId:sub.provider,category:"live",status:"ok",windows:[{id:"5h",label:"5h",remainingPercent:60}],
        fetchedAt:Date.now(),label:"Test"}
    ],localOnly:[],fetchedAt:Date.now(),offline:false});
    const parent = policy.reserve(policy.route({...request,models:list,endpoints:map}));
    const rpc = Object.assign(new EventEmitter(), {
      async sendCommand({type}: {type:string}) {
        return type === "get_available_models" ? {models:list} : {model:b};
      }
    }) as unknown as PiRpcProcess;
    expect(parent.task.subscription).toBe(true);
    await expect(policy.prepareAuxiliary(rpc,"unpriced",modelKey(c))).rejects.toThrow("费用授权");
    await policy.prepareAuxiliary(rpc,"paid child",modelKey(b),parent);
    rpc.emit("event",{type:"message_end",message:{role:"assistant",usage:{input:100,output:20}}});
    rpc.emit("exit");
    expect(parent.task).toMatchObject({subscription:false,children:1,calls:1});
    expect(parent.task.estimatedUsd).toBeGreaterThan(0);
    expect(policy.view().reservedUsd).toBe(0);
    policy.release(parent);
    await expect(policy.prepareAuxiliary(rpc,"late",modelKey(b),parent)).rejects.toThrow("父任务");
  });

  it("does not present a standard token estimate as the charge for Fast", () => {
    const policy = new ExecutionPolicy();
    policy.update({...policy.view(),pool:[modelKey(a)],allowPaid:true},models,endpoints);
    const route = {...policy.route(request),codexFast:true,estimate:undefined};
    expect(policy.decision(route)).toBe("unknown");
    const task = policy.reserve(route,"unknown");
    policy.record(task,{input:800,output:400});
    expect(task.task.unknown).toBe(1);
    expect(task.task.estimatedUsd).toBe(0);
    policy.release(task);
  });

  it("handles both RPC cost encodings and refuses non-numbers", () => {
    expect(sessionCostUsd(.4)).toBe(.4);
    expect(sessionCostUsd({total:.7})).toBe(.7);
    expect(sessionCostUsd(NaN)).toBeUndefined();
    expect(sessionCostUsd(-1)).toBeUndefined();
  });

  it("selects only the active branch, with no fallback to siblings", () => {
    const tree = [{id:"a"},{id:"b",parentId:"a"},{id:"c",parentId:"a"}];
    expect(activeBranch(tree,"c")).toEqual([tree[0],tree[2]]);
    expect(activeBranch(tree,"missing")).toEqual([]);
    expect(activeBranch([{id:"a",parentId:"a"}],"a")).toEqual([]);
  });

  it("defaults enableCodemode to true, persists toggles, and handles legacy settings files", () => {
    const root = mkdtempSync(join(tmpdir(), "piw-exec-cm-"));
    roots.push(root);
    const policy = new ExecutionPolicy(root);
    expect(policy.view().enableCodemode).toBe(true);
    policy.update({ ...policy.view(), enableCodemode: false }, models, endpoints);
    expect(policy.view().enableCodemode).toBe(false);
    expect(new ExecutionPolicy(root).view().enableCodemode).toBe(false);
    policy.update({ ...policy.view(), enableCodemode: true }, models, endpoints);
    expect(new ExecutionPolicy(root).view().enableCodemode).toBe(true);
  });
});
