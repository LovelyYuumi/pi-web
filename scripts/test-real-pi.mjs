// Run after npm run build: node scripts/test-real-pi.mjs
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../", import.meta.url));
const root = await mkdtemp(path.join(tmpdir(), "pi-studio-real-pi-"));
const home = path.join(root, "home");
const temp = path.join(root, "tmp");

try {
  await Promise.all([mkdir(home), mkdir(temp)]);
  const keep = /^(path|systemroot|windir|comspec|pathext|programfiles(?:\(x86\))?|programw6432|systemdrive|lang|lc_ctype|playwright_browsers_path)$/i;
  const system = Object.fromEntries(Object.entries(process.env).filter(([name]) => keep.test(name)));
  const pathKey = Object.keys(system).find(name => name.toLowerCase() === "path") ?? "PATH";
  system[pathKey] = [path.dirname(process.execPath), system[pathKey]].filter(Boolean).join(path.delimiter);
  // The managed installer also runs pi --version. Isolate it before downloading or probing Pi.
  for (const name of Object.keys(process.env)) delete process.env[name];
  Object.assign(process.env, system, {
    HOME: home, USERPROFILE: home,
    APPDATA: path.join(home, "AppData", "Roaming"), LOCALAPPDATA: path.join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: path.join(home, "config"), XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"), XDG_STATE_HOME: path.join(home, "state"),
    TMPDIR: temp, TMP: temp, TEMP: temp,
    GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(home, "empty-gitconfig"),
    PI_CODING_AGENT_DIR: path.join(root, "agent"), PI_WEB_STATE_DIR: path.join(root, "state"),
    // Keep Pi's catalog available during the Qoder setup test; that test isolates
    // native Pi startup from pi.dev separately before opening Studio sessions.
    PI_SKIP_VERSION_CHECK: "1", NO_COLOR: "1"
  });

  const { installManagedPiBinary, MANAGED_PI_VERSION } = await import("../dist/pi/install.js");
  const { REFERENCE_PI_VERSION } = await import("../dist/pi/discovery.js");
  assert.equal(MANAGED_PI_VERSION, REFERENCE_PI_VERSION, "Managed and reference Pi baselines disagree");
  // A fresh state dir forces the managed installer's official download and archive digest check.
  const pi = await installManagedPiBinary(process.env.PI_WEB_STATE_DIR);
  assert.equal(pi.version, MANAGED_PI_VERSION, "Official Pi executable version differs from the pin");
  console.log(`Verified official Pi ${pi.version} (${process.platform}-${process.arch})`);

  const env = {
    ...process.env,
    PI_WEB_PI_BIN: pi.path,
    [pathKey]: path.dirname(pi.path) + path.delimiter + process.env[pathKey]
  };
  // Smoke one fixture per workflow on the pinned Pi. Keep the full matrix
  // available for milestone verification without multiplying weekly CI time.
  for (const [script,...args] of [
    ["node_modules/vitest/vitest.mjs","run","test/integration/real-pi-e2e.test.ts"],
    ["test/context-replay.mjs"],
    ["test/read-replay.mjs"],
    ["test/codemode-replay.mjs"],
    ["test/hooks-permission-eval.mjs"],
    ["test/lsp-diagnostics-eval.mjs"],
    ["test/verification-loop-eval.mjs"],
    ["test/os-sandbox-eval.mjs"],
    ["test/codebase-intel-eval.mjs"],
    ["test/review-ci-loop-eval.mjs"],
    ["test/task-board-eval.mjs"],
    ["test/plan-replay.mjs","--quality"],
    ["test/plan-replay.mjs","--interruptions"]
  ]) {
    const result = spawnSync(process.execPath,[path.join(repo,script),...args],{
      cwd:repo,stdio:"inherit",env
    });
    if (result.error) throw result.error;
    if (result.status !== 0) {
      process.exitCode = result.status ?? 1;
      break;
    }
  }
} finally {
  await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
}
