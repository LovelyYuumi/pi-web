// Keep the signed app responsible for TCC. The bundled CLI's bare "mcp"
// otherwise searches /Applications and misses npm's copy of CuaDriver.app.
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { desktopDriver } from "./desktop-runtime.mjs";

const run = promisify(execFile);
const { binary } = desktopDriver();
const dir = mkdtempSync("/tmp/piw-cua-");
const socket = join(dir, "driver.sock");
let proxy;
let closing;
let launch;
function close() {
  return closing ??= (async () => {
    await launch?.catch(() => {});
    proxy?.kill();
    await run(binary, ["stop", "--socket", socket], { timeout: 4000 }).catch(() => {});
    rmSync(dir, { recursive: true, force: true });
  })();
}
process.stdin.once("end", () => void close());
process.once("SIGTERM", () => void close());
process.once("SIGINT", () => void close());
try {
  launch = run("/usr/bin/open", ["-n", "-g", resolve(binary, "../../.."), "--env", "CUA_DRIVER_RS_TELEMETRY_ENABLED=0", "--env", "DO_NOT_TRACK=1", "--args", "serve", "--socket", socket], { timeout: 10000 });
  await launch;
  const deadline = Date.now() + 15000;
  while (!closing && !existsSync(socket) && Date.now() < deadline) await delay(75);
  if (!closing && existsSync(socket)) {
    proxy = spawn(binary, ["mcp", "--socket", socket], { stdio: ["pipe", "pipe", "inherit"] });
    process.stdin.pipe(proxy.stdin);
    proxy.stdout.pipe(process.stdout);
    proxy.stdin.on("error", () => {});
    await new Promise((done, fail) => { proxy.once("exit", done); proxy.once("error", fail); });
  } else if (!closing) throw new Error("CuaDriver.app did not start.");
} finally { await close(); }
