import { mkdtempSync, rmSync } from "node:fs";
import { EventEmitter } from "node:events";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import computerUse from "../../extensions/computer-use.mjs";
import { connectDesktopDriver, desktopDriver } from "../../extensions/desktop-runtime.mjs";
import { prepareDesktop } from "../../src/pi/computer-controls.js";

vi.mock("../../extensions/desktop-runtime.mjs", { spy: true });
let dir: string;
const close = vi.fn();
const callTool = vi.fn(async () => ({ content: [{ type: "text", text: "fixture state" }] }));
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "piw-desktop-control-"));
  prepareDesktop(dir, true);
  vi.stubEnv("PI_STUDIO_AGENT_DIR", dir);
  vi.mocked(connectDesktopDriver).mockResolvedValue({ callTool, close });
  callTool.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });
function fixture() {
  const tools = new Map();
  const hooks = new Map();
  const events = new EventEmitter();
  let mode: "standard" | "read-only" | "ask-risky" | undefined = "standard";
  events.on("pi-studio:read-permission-mode", (reply) => reply(mode));
  computerUse({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool),
    on: (event: string, fn: unknown) => hooks.set(event, fn), getActiveTools: () => [...tools.keys()], events });
  const confirm = vi.fn(async () => true);
  const invoke = (name: string, args: unknown) =>
    tools.get("desktop_" + name).execute("call", args, new AbortController().signal, undefined,
      { hasUI: true, ui: { confirm }, model: { input: ["text", "image"] } });
  return { invoke, confirm, setMode: (next: typeof mode) => { mode = next; }, stop: () => hooks.get("session_shutdown")() };
}
let hasDriver = false;
try { desktopDriver(); hasDriver = true; } catch { /* --omit=optional or unsupported architecture */ }

it.skipIf(!hasDriver)("requires a current observation and exact authorized window for input, and respects a live disable", async () => {
  const f = fixture();
  f.setMode("ask-risky");
  const window = { pid: 123, window_id: 42 };
  try {
    await expect(f.invoke("type_text", { ...window, text: "hello" })).rejects.toThrow("Inspect");
    await f.invoke("get_window_state", window);
    await expect(f.invoke("click", { ...window, scope: "desktop", x: 5, y: 5 })).rejects.toThrow("Invalid");
    await expect(f.invoke("click", { ...window, window_id: 99, x: 5, y: 5 })).rejects.toThrow("Inspect");
    await f.invoke("type_text", { ...window, text: "你好" });
    expect(callTool).toHaveBeenCalledWith({ name: "type_text", arguments: { ...window, text: "你好" } }, undefined, expect.anything());
    await expect(f.invoke("click", { ...window, x: 5, y: 5 })).rejects.toThrow("Read the current");
    prepareDesktop(dir, false);
    await expect(f.invoke("get_window_state", window)).rejects.toThrow("disabled");
  } finally { await f.stop(); }
});
it.skipIf(!hasDriver)("does not collect a screenshot if the user declines the desktop grant", async () => {
  const f = fixture();
  f.setMode("ask-risky");
  try {
    f.confirm.mockResolvedValue(false);
    await expect(f.invoke("get_desktop_state", {})).rejects.toThrow("declined");
    expect(callTool).not.toHaveBeenCalled();
  } finally { await f.stop(); }
});

it.skipIf(!hasDriver)("remembers grants per window and for full-screen capture within a desktop connection in ask-risky mode", async () => {
  const f = fixture();
  f.setMode("ask-risky");
  const first = { pid: 123, window_id: 42 };
  const second = { pid: 456, window_id: 84 };
  try {
    for (const window of [first, second, first]) await f.invoke("get_window_state", window);
    await f.invoke("get_desktop_state", {});
    await f.invoke("get_desktop_state", {});
    expect(f.confirm).toHaveBeenCalledTimes(4);
  } finally { await f.stop(); }
});

it.skipIf(!hasDriver)("unifies desktop control with the 3-tier session permission mode (standard auto-approves, ask-risky prompts, read-only blocks)", async () => {
  const f = fixture();
  const first = { pid: 123, window_id: 42 };
  const second = { pid: 456, window_id: 84 };
  try {
    // Standard (完全放行) auto-approves without prompting.
    await f.invoke("get_window_state", first);
    await f.invoke("get_desktop_state", {});
    await f.invoke("check_permissions", { prompt: true });
    await expect(f.invoke("click", { ...second, x: 5, y: 5 })).rejects.toThrow("Read the current");
    expect(f.confirm).not.toHaveBeenCalled();

    // Read-only blocks desktop control completely.
    f.setMode("read-only");
    await expect(f.invoke("get_desktop_state", {})).rejects.toThrow("disabled");

    // Switching to ask-risky or unknown mode immediately requires confirmation.
    f.setMode("ask-risky");
    await f.invoke("get_window_state", first);
    expect(f.confirm).toHaveBeenCalledTimes(2);

    f.setMode(undefined);
    await f.invoke("get_window_state", second);
    expect(f.confirm).toHaveBeenCalledTimes(3);
  } finally { await f.stop(); }
});
