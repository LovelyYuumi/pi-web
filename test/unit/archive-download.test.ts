import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { archiveSize, downloadParts } from "../../src/pi/archive-download.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const block = 2 * 1024 * 1024;
const content = Buffer.concat([Buffer.alloc(block,1), Buffer.alloc(block,2), Buffer.alloc(block,3), Buffer.alloc(37,4)]);
function fixture() {
  const root = mkdtempSync(join(tmpdir(),"pi 下载-"));
  roots.push(root);
  return {
    bytes: content.length,
    expected: createHash("sha256").update(content).digest("hex"),
    destination: join(root,"pi.tar.gz"),
    cache: join(root,"cache"),
    signal: new AbortController().signal,
    async fetchPart(start:number, end:number, path:string) {
      writeFileSync(path,content.subarray(start,end+1));
      return 206;
    }
  };
}

it("honors only the final response and safe range sizes",()=>{
  const headers = "HTTP/1.1 302 Found\r\nContent-Length: 0\r\n\r\nHTTP/2 200\r\naccept-ranges: bytes\r\ncontent-length: 48202359\r\n\r\n";
  expect(archiveSize(headers)).toBe(48202359);
  for (const value of ["12","9999999999","-4000000","48202359x"]) {
    expect(archiveSize(headers.replace("48202359",value))).toBeUndefined();
  }
  expect(archiveSize(headers.replace("bytes","none"))).toBeUndefined();
  expect(archiveSize(headers.replace("200","403"))).toBeUndefined();
});

it("assembles verified ranges in order without a progress callback", async ()=>{
  const req=fixture();
  const calls=vi.fn(req.fetchPart);
  expect(await downloadParts({...req,fetchPart:calls})).toBe(true);
  expect(calls).toHaveBeenCalledTimes(4);
  expect(readFileSync(req.destination).equals(content)).toBe(true);
});

it("recovers after interruption and retries only missing or truncated ranges",async ()=>{
  const req=fixture();
  const partial=async (start:number,end:number,path:string)=>{
    if (start===block) return 416;
    return req.fetchPart(start,end,path);
  };
  expect(await downloadParts({...req,fetchPart:partial})).toBe(false);
  expect(existsSync(req.destination)).toBe(false);
  const calls:number[]=[];
  const progress=vi.fn();
  expect(await downloadParts({...req,progress,fetchPart:async (start,end,path)=>{
    calls.push(start);
    if (start===block && calls.filter(v=>v===start).length===1) return req.fetchPart(start,end-1,path);
    return req.fetchPart(start,end,path);
  }})).toBe(true);
  expect(calls).not.toContain(0);
  expect(calls.filter(v=>v===block)).toHaveLength(2);
  expect(progress).toHaveBeenLastCalledWith(4,4);
});

it("rejects a server ignoring Range and never trusts a corrupt cached part",async ()=>{
  const req=fixture();
  const ignored=vi.fn(async()=>200);
  expect(await downloadParts({...req,fetchPart:ignored})).toBe(false);
  expect(ignored).toHaveBeenCalledTimes(1);
  writeFileSync(join(req.cache,"0"),Buffer.alloc(block));
  expect(await downloadParts(req)).toBe(false);
  expect(existsSync(req.cache)).toBe(false);
  expect(await downloadParts(req)).toBe(true);
});
