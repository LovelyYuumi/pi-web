import { describe, expect, it, vi } from "vitest";

const spawnSyncMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  spawnSync: (...args: unknown[]) => spawnSyncMock(...args)
}));

import { resolveCommandOnPath } from "../../src/platform/pi-spawn.js";

function whereOutput(lines: string[], status = 0) {
  spawnSyncMock.mockReturnValue({ status, stdout: lines.join("\r\n") + "\r\n", stderr: "" });
}

describe("resolveCommandOnPath Windows shim preference", () => {
  it("prefers the .cmd shim over the extensionless npm POSIX shim", () => {
    whereOutput(["E:\\npm\\pi", "E:\\npm\\pi.cmd", "E:\\npm\\pi.ps1"]);
    expect(resolveCommandOnPath("pi", "win32")).toBe("E:\\npm\\pi.cmd");
  });

  it("still prefers a real .exe when present", () => {
    whereOutput(["E:\\npm\\pi", "E:\\npm\\pi.cmd", "E:\\tools\\pi.exe"]);
    expect(resolveCommandOnPath("pi", "win32")).toBe("E:\\tools\\pi.exe");
  });

  it("falls back to the first line when no executable or shim exists", () => {
    whereOutput(["E:\\npm\\pi"]);
    expect(resolveCommandOnPath("pi", "win32")).toBe("E:\\npm\\pi");
  });

  it("returns null when the lookup fails", () => {
    whereOutput([], 1);
    expect(resolveCommandOnPath("pi", "win32")).toBeNull();
  });

  it("keeps POSIX behavior unchanged", () => {
    spawnSyncMock.mockReturnValue({ status: 0, stdout: "/usr/local/bin/pi\n", stderr: "" });
    expect(resolveCommandOnPath("pi", "linux")).toBe("/usr/local/bin/pi");
  });
});