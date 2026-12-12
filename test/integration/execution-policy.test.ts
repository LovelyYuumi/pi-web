import fs from "node:fs";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, expect, it, vi } from "vitest";
import { PiRpcProcess } from "../../src/pi/rpc-process.js";
import { SessionRuntime } from "../../src/server/session-runtime.js";
import { ExecutionPolicy } from "../../src/server/execution-policy.js";

const piBin = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const dispose of cleanups.splice(0)) await dispose(); });

async function setup(offline = true) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "piw-routing-"));
  const agentDir = path.join(cwd,"agent");
  fs.mkdirSync(agentDir);
  fs.writeFileSync(path.join(agentDir,"models.json"), JSON.stringify({providers:{
    custom:{baseUrl:"https://example.invalid",models:[{id:"unpriced",name:"Custom"}]}
  }}));
  const execution = new ExecutionPolicy(cwd);
  const rt = new SessionRuntime({sessionKey:"s",projectId:"p",projectName:"test",piBin,cwd,agentDir,
    sessionDir:path.join(cwd,"sessions"),execution,offline});
  cleanups.push(async()=>{await rt.shutdown(); fs.rmSync(cwd,{recursive:true,force:true});});
  await rt.ensureStarted();
  return rt;
}

it("derives the first title locally without starting another Pi process", async () => {
  const rt = await setup(false);
  const start = vi.spyOn(PiRpcProcess.prototype, "start");
  try {
    await rt.sendPrompt({message:"Fix the project list\nKeep scroll position"});
    await vi.waitFor(() => expect(rt.getSnapshot().sessionName).toBe("Fix the project list"));
    expect(start).not.toHaveBeenCalled();
  } finally {
    start.mockRestore();
  }
});

it("uses only a recent main conversation cache observation for a follow-up", async () => {
  const rt = await setup();
  rt.configureExecution({...rt.executionView()!,mode:"balanced",allowPaid:true,pool:["fake-anthropic/fake-sonnet","fake-openai/fake-fast"]});
  await rt.sendPrompt({message:"[CACHE_HIT] refactor"});
  await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
  expect(rt.getSnapshot().turns.at(-1)?.cacheUsage).toMatchObject({input:10,cacheRead:80,cacheWrite:10});
  await rt.sendPrompt({message:"continue"});
  await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
  expect(rt.executionView()?.last?.cacheDecision).toBe("reuse");
  expect(rt.executionView()?.last?.priorCacheRate).toBe(.8);
  await rt.sendPrompt({message:"continue"});
  await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
  expect(rt.executionView()?.last?.cacheDecision).toBeUndefined();
});

it("keeps a newer thinking choice when a previous history refresh finishes late", async () => {
  const rt = await setup();
  rt.configureExecution({...rt.executionView()!,allowPaid:true,pool:["fake-anthropic/fake-sonnet","fake-openai/fake-fast"]});
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let waiting = false;
  const original = PiRpcProcess.prototype.sendCommand;
  const command = vi.spyOn(PiRpcProcess.prototype, "sendCommand").mockImplementation(async function (
    this: PiRpcProcess, request, timeout
  ) {
    const result = await original.call(this, request, timeout);
    if (request.type === "get_entries") {
      waiting = true;
      await blocked;
    }
    return result;
  });
  try {
    await rt.sendPrompt({message:"[CACHE_HIT] refactor"});
    await vi.waitFor(() => expect(waiting && !rt.isBusy).toBe(true));
    await rt.setThinkingLevel("high");
    release();
    await new Promise(resolve => setImmediate(resolve));
    expect(rt.getSnapshot().thinkingLevel).toBe("high");
    await rt.sendPrompt({message:"continue"});
    await vi.waitFor(() => expect(rt.isBusy).toBe(false));
    expect(rt.executionView()?.last?.priorCacheRate).toBeUndefined();
  } finally {
    release();
    command.mockRestore();
  }
});

it("discards the warm route when reasoning, log or file reuse policy changes", async () => {
  const rt = await setup();
  rt.configureExecution({...rt.executionView()!,allowPaid:true,pool:["fake-anthropic/fake-sonnet","fake-openai/fake-fast"]});
  for (const control of ["thinking","logs","reads"]) {
    await rt.sendPrompt({message:"[CACHE_HIT] refactor"});
    await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
    if (control === "thinking") await rt.setThinkingLevel("high");
    else if (control === "logs") rt.configureExecution({...rt.executionView()!,foldToolLogs:false});
    else rt.configureExecution({...rt.executionView()!,reuseFileReads:false});
    await rt.sendPrompt({message:"continue"});
    await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
    expect(rt.executionView()?.last?.priorCacheRate).toBeUndefined();
  }
});

it("ties a shell test result to the Git state before it ran and preserves the reported exit code", async () => {
  const rt = await setup();
  const git = (...args: string[]) => execFileSync("git",args,{cwd:rt.cwd,encoding:"utf8"});
  git("init","-q");
  git("-c","user.name=Tester","-c","user.email=test@example.invalid","commit","--allow-empty","-qm","initial");
  const head = git("rev-parse","HEAD").trim();
  await rt.sendPrompt({message:"[TEST_FAIL]"});
  await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
  expect(rt.getSnapshot().turns.at(-1)?.toolCalls[0]).toMatchObject({exitCode:1,checkBase:{head,dirty:true}});
});

it("routes a short task, charges its real usage once and locks a manual choice",async()=>{
  const rt=await setup();
  rt.configureExecution({...rt.executionView()!,mode:"economy",allowPaid:true,pool:["fake-anthropic/fake-sonnet","fake-openai/fake-fast"]});
  const request={message:"short task",clientRequestId:"same"};
  await Promise.all([rt.sendPrompt(request),rt.sendPrompt(request)]);
  await vi.waitFor(()=>expect(rt.executionView()?.last?.calls).toBe(1));
  expect(rt.getSnapshot().model?.id).toBe("fake-fast");
  expect(rt.getSnapshot().turns).toHaveLength(1);
  expect(rt.getSnapshot().turns[0].taskUsage?.output).toBe(20);
  expect(rt.executionView()?.spentUsd).toBeGreaterThan(0);
  expect(rt.executionView()?.reservedUsd).toBe(0);
  await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
  await rt.setModel("fake-anthropic","fake-sonnet",true);
  expect(rt.executionView()?.locked).toBe("fake-anthropic/fake-sonnet");
  await rt.sendPrompt({message:"second"});
  await vi.waitFor(()=>expect(rt.getSnapshot().turns.length).toBe(2));
  expect(rt.getSnapshot().model?.id).toBe("fake-sonnet");
});

it("asks once on demand for an unknown price, preserves cancellation and requires fresh consent for another task",async()=>{
  const rt=await setup();
  rt.configureExecution({...rt.executionView()!,pool:["custom/unpriced"],allowPaid:true});
  const sent=rt.sendPrompt({message:"One",clientRequestId:"first"});
  const same=rt.sendPrompt({message:"One",clientRequestId:"first"});
  await vi.waitFor(()=>expect(rt.getSnapshot().pendingDialogs.length).toBe(1));
  const d=rt.getSnapshot().pendingDialogs[0];
  expect(d).toMatchObject({method:"confirm",message:expect.stringContaining("费用未知")});
  expect(rt.getSnapshot().turns).toHaveLength(0);
  expect(rt.respondExtensionDialog(d.id,{confirmed:true})).toBe(true);
  expect(rt.respondExtensionDialog(d.id,{confirmed:true})).toBe(false);
  await Promise.all([sent,same]);
  await vi.waitFor(()=>expect(rt.executionView()?.unknown).toBe(1));
  await vi.waitFor(()=>expect(rt.isBusy).toBe(false));
  const next=rt.sendPrompt({message:"Two",clientRequestId:"second"});
  await vi.waitFor(()=>expect(rt.getSnapshot().pendingDialogs.length).toBe(1));
  rt.respondExtensionDialog(rt.getSnapshot().pendingDialogs[0].id,{confirmed:false});
  await expect(next).rejects.toThrow("取消");
  expect(rt.getSnapshot().turns).toHaveLength(1);
  expect(rt.getSnapshot().pendingDialogs).toEqual([]);
});
