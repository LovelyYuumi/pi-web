// After building, run with an optional path to another checkout's dist for paired comparisons.
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { existsSync } from "node:fs";

const dist = resolve(process.argv[2] ?? "dist");
const moduleAt = name => import(pathToFileURL(join(dist, name + ".js")).href);
const { listFolderTreePage } = await moduleAt("server/workspace-inspector");
const root = await mkdtemp(join(tmpdir(), "piw-local-bench-"));
const tree = join(root, "tree");
const sessions = join(root, "sessions");
const count = 5000;
let usage;
try {
  await mkdir(tree);
  await mkdir(sessions);
  const stamp = Date.now();
  async function batches(size, fn) {
    for (let i=0; i<size; i+=50) await Promise.all(Array.from({ length:50 }, (_, j) => fn(i+j)));
  }
  await batches(count, i => writeFile(join(tree, "sample-" + (997*i%count) + ".ts"), ""));
  await batches(1000, i => writeFile(join(sessions, i + ".jsonl"), Array.from({length:20}, (_,j) =>
    JSON.stringify({type:"message", id:i+"-"+j, message:{role:"assistant",provider:"local",model:"demo", timestamp:stamp,usage:{input:100,output:20,totalTokens:120}}})).join("\n")+"\n"));
  const times = [];
  const names = new Set();
  for (let i=0; i<31; i++) {
    const t = performance.now();
    const page = await listFolderTreePage("f", tree, "", false, i%10*500, null);
    assert.equal(page.entries.length,500);
    if (i) times.push(performance.now()-t);
    for (const e of page.entries) names.add(e.name);
  }
  assert.equal(names.size,count);
  times.sort((a,b)=>a-b);
  console.log("5k files / 30 pages, ms", {median:times[14].toFixed(2), p95:times[28].toFixed(2)});
  const useWorker = existsSync(join(dist, "pi/usage-queries.js"));
  usage = useWorker ? new (await moduleAt("pi/usage-queries")).UsageQueries(root)
    : new (await moduleAt("pi/usage-analytics")).LocalUsageAnalyticsScanner(root);
  let last=performance.now(), longest=0;
  const start=last;
  function tick() { const now=performance.now(); longest=Math.max(longest,now-last); last=now; }
  const interval = setInterval(tick, 2);
  try {
    const { summary } = await usage.query("all");
    tick();
    assert.equal(summary.totalTokens, 2400000);
    assert.equal(summary.calls,20000);
    console.log("1k sessions / 20k responses, ms", {worker:useWorker, elapsed:(performance.now()-start).toFixed(2),longestTickGap:longest.toFixed(2)});
    if (useWorker) {
      const [local, analytics] = await Promise.all([usage.local(),usage.query("all")]);
      assert.equal(local.get("local").todayTokens,analytics.summary.totalTokens);
    }
  } finally { clearInterval(interval); }
} finally {
  usage?.close?.();
  await rm(root, { recursive:true, force:true });
}
