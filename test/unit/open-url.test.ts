import { describe, expect, it, vi } from "vitest";

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({
  spawn: (...args: unknown[]) => spawnMock(...args)
}));

import { openBrowserUrl } from "../../src/platform/open-url.js";

function fakeChild() {
  return {
    once: (_event: string, cb: (code?: number) => void) => {
      if (_event === "exit") setTimeout(() => cb(0), 0);
      return fakeChild();
    },
    unref: () => {}
  };
}

describe("openBrowserUrl launching", () => {
  it("passes the URL verbatim without a shell on Windows", async () => {
    spawnMock.mockImplementation(() => fakeChild());
    const url = "https://auth.openai.com/authorize?a=1&b=2#frag";
    const ok = await openBrowserUrl(url);
    expect(ok).toBe(true);
    const [file, args] = spawnMock.mock.calls[0] as [string, string[]];
    if (process.platform === "win32") {
      expect(file).toBe("rundll32.exe");
      expect(args).toEqual(["url.dll,FileProtocolHandler", url]);
    } else if (process.platform === "darwin") {
      expect(file).toBe("open");
    } else {
      expect(file).toBe("xdg-open");
    }
    expect(args).not.toContain("/c");
  });

  it("refuses URLs with quotes, whitespace, NUL, or control bytes", async () => {
    spawnMock.mockClear();
    expect(await openBrowserUrl('https://x.com/"a')).toBe(false);
    expect(await openBrowserUrl("https://x.com/a b")).toBe(false);
    expect(await openBrowserUrl("https://x.com/\u0000a")).toBe(false);
    expect(await openBrowserUrl("https://x.com/\u0007a")).toBe(false);
    expect(await openBrowserUrl("https://x.com/a\\b")).toBe(false);
    expect(spawnMock).not.toHaveBeenCalled();
  });

  it("resolves false if spawn throws synchronously", async () => {
    spawnMock.mockImplementationOnce(() => {
      throw new Error("spawn failure");
    });
    expect(await openBrowserUrl("https://auth.openai.com/ok")).toBe(false);
  });
});