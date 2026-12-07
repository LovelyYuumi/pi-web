import { mkdtempSync, rmSync } from "node:fs";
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
  computerUse({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool),
    on: (event: string, fn: unknown) => hooks.set(event, fn), getActiveTools: () => [...tools.keys()], events: { on: vi.fn() } });
  const confirm = vi.fn(async () => true);
  const invoke = (name: string, args: unknown) =>
    tools.get("desktop_" + name).execute("call", args, new AbortController().signal, undefined,
      { hasUI: true, ui: { confirm }, model: { input: ["text", "image"] } });
  return { invoke, confirm, stop: () => hooks.get("session_shutdown")() };
}
let hasDriver = false;
try { desktopDriver(); hasDriver = true; } catch { /* --omit=optional or unsupported architecture */ }

it.skipIf(!hasDriver)("requires a current observation and exact authorized window for input, and respects a live disable", async () => {
  const f = fixture();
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
  try {
    f.confirm.mockResolvedValue(false);
    await expect(f.invoke("get_desktop_state", {})).rejects.toThrow("declined");
    expect(callTool).not.toHaveBeenCalled();
  } finally { await f.stop(); }
});
