import { afterEach, beforeEach, expect, it } from "vitest";
import { mkdtemp, rm, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectBrief } from "../../src/pi/project-brief.js";

let cwd: string;
beforeEach(async () => { cwd = await mkdtemp(join(tmpdir(),"studio-brief-")); });
afterEach(async () => { await rm(cwd,{recursive:true,force:true}); });
const add = (name:string,text = "") => writeFile(join(cwd,name),text);

it("only returns fixed filenames and suggested commands, never script contents",async () => {
  await add("package.json", JSON.stringify({packageManager:"pnpm@10", scripts:{
    test:"private text", lint:" ", other:"hello", build:"compile"
  }}));
  await add("tsconfig.json");
  await add("AGENTS.md","private instructions");
  await add(".env");
  expect(await projectBrief(cwd)).toEqual({stack:["Node.js","TypeScript","pnpm"],
    files:["AGENTS.md","package.json","tsconfig.json"],checks:["pnpm run test","pnpm run build"], ambiguousManager:false});
  await add("yarn.lock");
  expect(await projectBrief(cwd)).toMatchObject({checks:[],ambiguousManager:true});
});

it("degrades on missing, oversize and malformed manifests",async () => {
  expect((await projectBrief(cwd)).files).toEqual([]);
  await add("Cargo.toml");
  await add("go.mod");
  await add("package-lock.json");
  for (const body of ["{", JSON.stringify({padding:" ".repeat(131072),scripts:{test:"ok"}})]) {
    await add("package.json",body);
    expect((await projectBrief(cwd)).checks).toEqual(["cargo test","go test ./..."]);
  }
});

it.skipIf(process.platform==="win32")("ignores symlinks",async () => {
  await add("other",'{"scripts":{"test":"ok"}}');
  await symlink("other",join(cwd,"package.json"));
  await add("yarn.lock");
  expect(await projectBrief(cwd)).toMatchObject({files:[],checks:[]});
});
