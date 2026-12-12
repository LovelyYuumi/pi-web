import { expect, it } from "vitest";
import { rejection } from "../../extensions/goal-audit.mjs";
import { reviewChanges } from "../../src/server/goal-review.js";

function change(path:string, after:string, before="", planned=true) {
  return {path, planned, before:Buffer.from(before), after:Buffer.from(after),sensitive:false};
}

it("finds newly introduced defects without retaining changed source",()=>{
  const report=reviewChanges([
    change("package.json","{private content", "{}"),
    change("src/test.ts","ok\n<<<<<<< private content\nfirst\n=======\nsecond\n>>>>>>> incoming","ok"),
    change("a.spec.ts","test.only('private content',()=>{})")
  ]);
  expect(report.reviewed).toBe(3);
  expect(report.blockers).toHaveLength(3);
  expect(report.blockers.join(" ")).toMatch(/invalid JSON.*line 2.*focused test/);
  expect(JSON.stringify(report)).not.toContain("private content");
});

it("keeps prior issues and normal test strings out of the repair queue",()=>{
  const report=reviewChanges([
    change("a.test.js","// ok\nit.only('legacy')","it.only('legacy')"),
    change("example.ts","const message = '<<<<<<< sample'"),
    change("manifest.json","invalid","was invalid"),
    change("a.md","a\n<<<<<<< doc","<<<<<<< doc"),
    change("code.ts","export const ok = 2","export const ok = 1")
  ]);
  expect(report.blockers).toEqual([]);
  expect(report.manual).toEqual([]);
});

it("combines flags per file and never suggests auto-repair of a file outside the plan",()=>{
  const report=reviewChanges([
    change("src/foo.ts","export const renamed = 1","export const old = 1"),
    change("tests/foo.ts","it.skip('one')\ntest.only('two')","",false),
    change("file.js","", "existing"),
  ]);
  expect(report.outside).toBe(1);
  expect(report.blockers).toEqual([]);
  expect(report.manual).toHaveLength(3);
  expect(report.manual.join(" ")).toMatch(/导出声明减少.*计划外改动.*跳过测试.*代码风险.*文件已清空/);
});

it("leaves examples and isolated markers for a human decision",()=>{
  const report=reviewChanges([
    change("guide.md","<<<<<<< example\na\n=======\nb\n>>>>>>> example"),
    change("sample.ts","<<<<<<< example")
  ]);
  expect(report.blockers).toEqual([]);
  expect(report.manual).toHaveLength(2);
});

it("does not mistake Python helpers or documentation in test folders for focused tests",()=>{
  expect(reviewChanges([change("tests/helpers.py","fit(data)"),change("tests/README.md","test.only()")]).blockers).toEqual([]);
});

it("does not reset a repeated review failure just because line numbers changed",()=>{
  const key=(path:string,n:number)=>rejection(undefined,new Map(),[],[path+" · focused test at line "+n])?.key;
  expect(key("first.spec.ts",1)).toBe(key("first.spec.ts",6));
  expect(key("first.spec.ts",1)).not.toBe(key("other.spec.ts",1));
});

it("keeps native diff targets separate from normalized, shortened or private labels",()=>{
  const name = "D:\\project\\"+"a".repeat(185)+".ts";
  const report=reviewChanges([change(name,"edited","",false)]);
  expect(report.manual[0]).not.toContain(name);
  expect(report.focusPath).toBe(name);
  expect(reviewChanges([change(".env.private","secret","",false)]).focusPath).toBeUndefined();
});

it("bounds snapshot inspection and hides sensitive names",()=>{
  const report=reviewChanges([change(".env.secret","value","",false),
    change("big","a".repeat(400000)),...Array.from({length:55},(_,i)=>change(i+".ts","hello"))]);
  expect(report.partial).toBe(true);
  expect(report.reviewed).toBe(46);
  expect(JSON.stringify(report)).not.toContain(".env");
});
