import { afterEach, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import codexFast, { fastModels } from "../../extensions/codex-fast.mjs";

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "codex-fast-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive:true,force:true});
});

it("respects explicit tier availability and falls back when the app is absent", () => {
  const dir = temp();
  expect(fastModels(dir).has("gpt-6.3-astra")).toBe(true);
  writeFileSync(join(dir,"models_cache.json"), JSON.stringify({models:[
    {slug:"gpt-6.3-astra",service_tiers:[]},
    {slug:"gpt-test-new",service_tiers:[{id:"priority"}]},
    {slug:"gpt-test-old",additional_speed_tiers:["fast"]},
    {slug:"unrelated",service_tiers:[{id:"priority"}]}
  ]}));
  const ids = fastModels(dir);
  expect(ids.has("gpt-6.3-astra")).toBe(false);
  expect(ids.has("gpt-test-new")).toBe(true);
  expect(ids.has("gpt-test-old")).toBe(true);
  expect(ids.has("unrelated")).toBe(false);
});

it("only rewrites matching Codex OAuth payloads, preserving reasoning and caller data", () => {
  const dir = temp();
  const file = join(dir, "flag");
  vi.stubEnv("CODEX_HOME",dir);
  vi.stubEnv("PI_STUDIO_CODEX_FAST_FILE",file);
  const handlers = new Map<string, Function>();
  codexFast({on: (name:string, fn:Function) => handlers.set(name,fn)});
  const model = {provider:"openai-codex", api:"openai-codex-responses", id:"gpt-6.3-astra", baseUrl:"https://chatgpt.com/backend-api"};
  const ctx = {model, modelRegistry:{getAll:() => [model],isUsingOAuth:() => true},ui:{setStatus:vi.fn()}};
  handlers.get("session_start")!({},ctx);
  const rewrite = handlers.get("before_provider_request")!;
  const payload = Object.freeze({model:model.id, reasoning:{effort:"high"}});
  expect(rewrite({payload},ctx)).toBeUndefined();
  writeFileSync(file,model.id);
  expect(rewrite({payload},ctx)).toEqual({...payload, service_tier:"priority"});
  expect(rewrite({payload:{...payload,model:"other"}},ctx)).toBeUndefined();
  for (const diff of [{provider:"openai"},{api:"openai-responses"},{baseUrl:"https://example.invalid"}]) {
    expect(rewrite({payload},{...ctx,model:{...model,...diff}})).toBeUndefined();
  }
  ctx.modelRegistry.isUsingOAuth = () => false;
  expect(rewrite({payload},ctx)).toBeUndefined();
});
