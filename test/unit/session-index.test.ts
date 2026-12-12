import { sessionCost } from "../../web/src/lib/session-cost.js";
import { reviewRequest, localReviewOrigin } from "../../src/shared/local-review.js";
import { describe, expect, it } from "vitest";
import type { SessionFileChangeSummary, Turn } from "../../src/shared/types.js";
import { findTurns, sessionOutputs } from "../../web/src/lib/session-index.js";

function turn(id: string, text: string): Turn {
  return {
    id, userMessage: { text, timestamp: 1 }, status: "completed", startedAt: 1,
    assistantText: "output only", toolCalls: [], thinkingBlocks: [],
    liveStatusText: "", summaryLabel: "",
    stats: { toolCallCount: 0, toolErrorCount: 0, thinkingBlockCount: 0 }
  };
}
function file(path: string, folderId = "main"): SessionFileChangeSummary {
  return { path, relPath: path, folderId, added: 1, removed: 0, kind:"edited",
    source:"edit", latestTurnId:"one", turnCount:1, revertible:false };
}

describe("session overview", () => {
  it("weights input by volume, separates model transitions and rejects incomplete prices", () => {
    const sample = (id:string, model:string, input:number, cacheRead:number):Turn => ({
      ...turn(id,""), modelsUsed:[{provider:"test",id:model}],
      cacheUsage:{input,cacheRead,cacheWrite:10,lastRead:cacheRead}
    });
    const first = sample("a","one",80,910), second = sample("b","one",0,90), third = sample("c","two",90,0);
    first.taskUsage = {calls:2,estimatedUsd:0.25,unknown:0,subscription:false} as Turn["taskUsage"];
    second.taskUsage = {...first.taskUsage!,subscription:true};
    third.taskUsage = {...first.taskUsage!,unknown:1};
    const command = turn("local","/goal status");
    command.userMessage.kind = "command";
    const data = sessionCost([first,second,third,{...first,status:"running"},command]);
    expect(data).toMatchObject({total:3,estimate:.25,priced:1,subscription:1,
      all:{input:170,cacheRead:1000,cacheWrite:30}, same:{count:1,cacheRead:90},
      switched:{count:1,cacheRead:0},drop:{number:3,points:.9,switched:true}});
    expect(sessionCost([first,{...second,modelsUsed:undefined},third]).switched.count).toBe(0);
  });

  it("validates origin and a bounded viewport set again on the server", () => {
    const target = {address:"http://localhost:5173",widths:[390,1366]};
    expect(reviewRequest(target,4721)).toEqual({origin:target.address,widths:target.widths});
    expect(reviewRequest(target,5173)).toBeUndefined();
    for (const widths of [[],[390,390],[0],[9000],["390"]]) expect(reviewRequest({...target,widths},4721)).toBeUndefined();
    expect(reviewRequest({...target,address:"https://example.org:443"},4721)).toBeUndefined();
  });

  it("keeps credentials, redirects and non-local origins out of review drafts", () => {
    expect(localReviewOrigin("http://localhost:5173/")).toBe("http://localhost:5173");
    expect(localReviewOrigin("https://[::1]:8080")).toBe("https://[::1]:8080");
    for (const host of ["user@localhost:3000","localhost.example:22","127.0.0.1:0","localhost:65536",
      "localhost:1234/?q=1","localhost:1234/#code=secret","localhost:3000/path","127.0.0.1:80\\@example.org"]) {
      expect(localReviewOrigin("http://" + host)).toBeUndefined();
    }
  });

  it("combines turn number, problem and path filters without indexing replies", () => {
    const first = turn("one", "Check search");
    first.fileChanges = [file("src/Result.ts")];
    const second = turn("two", "暂停搜索");
    second.status = "interrupted";
    second.fileChanges = [{...file("src/Search.ts"), reverted:true}];
    const last = turn("three", "修复搜索");
    last.status = "waiting_input";
    const turns = [first, second, last];
    expect(findTurns(turns, "搜索", "issues")).toEqual([2,1]);
    expect(findTurns(turns, " SEARCH ", "changes")).toEqual([0]);
    expect(findTurns(turns, "result.ts", "all")).toEqual([0]);
    expect(findTurns(turns, "#2", "all")).toEqual([1]);
    expect(findTurns(turns, "output only", "all")).toEqual([]);
    expect(findTurns(turns, "#0", "all")).toEqual([]);
  });

  it("does not collapse same-name documents from different folders or list removed outputs", () => {
    const latest = turn("one", "Show docs");
    const image = ".pi-studio-images/01234567-1234-abcd-0000-0123456789ab.png";
    latest.generatedImages = [image,image,"../not-allowed.png"];
    const changes = [file("readme.md"),file("readme.md","other"),file("main.ts"),
      {...file("outside.md"), external:true}, {...file("old.png"), reverted:true},
      {...file("removed.html"),kind:"deleted" as const}];
    expect(sessionOutputs(changes,[latest]).map(x => x.latestTurnId)).toEqual(["one","one","one"]);
    expect(sessionOutputs(changes,[latest]).map(x => x.path)).toEqual(["readme.md","readme.md",image]);
    expect(sessionOutputs([{...file(image),reverted:true}],[latest])).toEqual([]);
  });
});
