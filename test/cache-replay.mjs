// After npm run build: node test/cache-replay.mjs. All prices, cache outcomes and latencies are synthetic.
import assert from "node:assert/strict";
import {ExecutionPolicy,endpointStamp} from "../dist/server/execution-policy.js";
import {sanitizeModelInfo} from "../dist/shared/types.js";
import {modelKey} from "../dist/shared/model-scope.js";

const current=sanitizeModelInfo({provider:"fixture",id:"A",cost:{input:1,cacheRead:.1,cacheWrite:1.25,output:2}});
const other=sanitizeModelInfo({provider:"fixture",id:"B",cost:{input:.7,cacheRead:.2,cacheWrite:.7,output:1.5}});
const models=[current,other];
const endpoints=new Map(models.map(m=>[modelKey(m),endpointStamp(m)]));
const rows=[];
for (const [profile,context] of [["short",512],["bug",4000],["feature",12000],["review",24000],["migration",48000],["long",96000]]) {
  for (const [scenario,prior,actual] of [["cold",0,0],["partial",.5,.5],["warm",.96,.96],["evicted",.96,0]]) {
    const policy=new ExecutionPolicy();
    policy.update({...policy.view(),pool:models.map(modelKey),mode:"economy",allowPaid:true},models,endpoints);
    const request={current,models,endpoints,context,images:0,complex:profile==="migration",text:profile};
    const cold=policy.route(request);
    const cache={endpoint:endpoints.get(modelKey(current)),observedAt:Date.now(),rate:prior,read:Math.floor(prior*context)};
    const aware=policy.route({...request,cache});
    function replay(route) {
      const read=route.model===current ? Math.floor(actual*context) : 0;
      const write=Math.floor((context-read)*.2);
      const allocation=policy.reserve(route);
      policy.record(allocation,{input:context-read-write+500,output:request.complex?3500:700,cacheRead:read,cacheWrite:write});
      policy.release(allocation);
      assert.equal(policy.view().reservedUsd,0);
      return {selected:route.model.id,read,write,usd:allocation.task.estimatedUsd};
    }
    const row={profile,context,scenario,withoutHint:replay(cold),withHint:replay(aware)};
    if (scenario==="cold") assert.deepEqual(row.withHint,row.withoutHint);
    rows.push(row);
  }
}
assert.equal(rows.length,24);
assert.ok(rows.some(r=>r.withHint.usd<r.withoutHint.usd));
assert.ok(rows.some(r=>r.withHint.usd>r.withoutHint.usd));
console.log(JSON.stringify({synthetic:true,mode:"economy",models:models.map(m=>({id:m.id,cost:m.cost})),rows},null,2));
