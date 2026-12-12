import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { appendFile, lstat, mkdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";

const PART_BYTES = 2 * 1024 * 1024;
const MAX_BYTES = 256 * 1024 * 1024;

export async function archiveDigest(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

// curl follows HTTPS redirects. Ignore all headers except the final response's
// length. Signed redirect URLs must not enter persisted state or diagnostics.
export function archiveSize(headers: string) {
  const last = headers.trim().split(/\r?\n\r?\n/).at(-1) ?? "";
  if (!/^HTTP\/\S+ 200\b/i.test(last) || !/^accept-ranges:\s*bytes\s*$/im.test(last)) return;
  const bytes = Number(/^content-length:\s*(\d+)\s*$/im.exec(last)?.[1]);
  if (Number.isSafeInteger(bytes) && bytes > PART_BYTES && bytes <= MAX_BYTES) return bytes;
}

interface Transfer {
  cache: string;
  destination: string;
  bytes: number;
  expected: string;
  signal: AbortSignal;
  fetchPart: (start:number, end:number, output:string) => Promise<number>;
  progress?: (done:number,total:number) => void;
}

async function hasPart(path:string, expected:number) {
  const info = await lstat(path).catch(()=>undefined);
  return info?.isFile() && info.size === expected;
}

// Called under the managed install lock. Only complete chunks are published.
// They remain untrusted until the assembled archive matches the pinned digest.
export async function downloadParts({cache,destination,bytes,expected,signal,fetchPart,progress}:Transfer) {
  if (!Number.isSafeInteger(bytes) || bytes <= PART_BYTES || bytes > MAX_BYTES) return false;
  const existing = await lstat(cache).catch(()=>undefined);
  if (existing && !existing.isDirectory()) return false;
  if (!existing) await mkdir(cache,{mode:0o700});
  const count = Math.ceil(bytes / PART_BYTES);
  const part = (i:number) => join(cache,String(i));
  let cursor=0, done=0, stopped=false;
  async function worker() {
    while (!stopped && cursor<count && !signal.aborted) {
      const i=cursor++;
      const start=i*PART_BYTES, end=Math.min(bytes,start+PART_BYTES)-1;
      const output=destination+".part-"+i;
      if (!await hasPart(part(i),end-start+1)) {
        for (let attempt=0;attempt<3 && !signal.aborted;attempt++) {
          if (attempt) await delay(400*attempt,undefined,{signal});
          const status = await fetchPart(start,end,output);
          if (status===200 || status===416) { stopped=true; return; }
          if (status===206 && await hasPart(output,end-start+1)) {
            await rename(output,part(i));
            break;
          }
        }
        if (!await hasPart(part(i),end-start+1)) { stopped=true; return; }
      }
      done++;
      progress?.(done,count);
    }
  }
  // Probe one range before fanning out. Some proxies silently ignore Range.
  const first = await hasPart(part(0),PART_BYTES);
  if (!first) {
    const output=destination+".probe";
    const status=await fetchPart(0,PART_BYTES-1,output);
    if (status===200 || status===416) return false;
    if (status===206 && await hasPart(output,PART_BYTES)) await rename(output,part(0));
  }
  const workers=await Promise.allSettled(Array.from({length:3},worker));
  for (const result of workers) if (result.status==="rejected") throw result.reason;
  if (done!==count || signal.aborted) return false;
  for (let i=0;i<count;i++) {
    signal.throwIfAborted();
    await appendFile(destination,await readFile(part(i)),{flag:i===0?"w":"a",mode:0o600});
  }
  const valid=await archiveDigest(destination)===expected;
  if (!valid) await rm(cache,{recursive:true,force:true});
  return valid;
}
