import { tmpdir } from "node:os";
import { describe, expect, it, vi } from "vitest";
import { ProviderAuthManager, selectAutoOpenUrl } from "../../src/pi/provider-auth.js";
import * as browser from "../../src/platform/open-url.js";
import * as pty from "../../src/platform/pty.js";

describe("account sign-in method", () => {
  it.each([
    { provider: "openai-codex", local: true, noBrowser: false, studioOpens: false },
    { provider: "openai-codex", local: false, noBrowser: true, studioOpens: false },
    { provider: "anthropic", local: true, noBrowser: false, studioOpens: false },
    { provider: "radius", local: true, noBrowser: false, studioOpens: false },
    { provider: "radius", local: false, noBrowser: true, studioOpens: false },
    { provider: "github-copilot", local: true, noBrowser: true, studioOpens: true },
  ])("$provider with local=$local passes --no-browser=$noBrowser", ({ provider, local, noBrowser, studioOpens }) => {
    const url = "https://auth.example.test/authorize";
    const open = vi.spyOn(browser, "openBrowserUrl").mockResolvedValue(true);
    const spawn = vi.spyOn(pty, "spawnPtyProcess").mockReturnValue({
      backend: "node-pty", write: vi.fn(), resize: vi.fn(), kill: vi.fn(),
      onData: (cb) => cb(Buffer.from(`Open this URL to sign in:\n${url}\n`)),
      onExit: vi.fn(), onError: vi.fn(),
    });
    const manager = new ProviderAuthManager({ piBin: "pi.exe", agentDirOverride: tmpdir() });
    try {
      const flow = manager.startAccountLoginFlow(provider, undefined, { autoOpenBrowser: local });
      const args = spawn.mock.calls[0]![0].args;
      expect(args.slice(args.indexOf("auth"))).toEqual(noBrowser ? ["auth", "login", provider, "--no-browser"] : ["auth", "login", provider]);
      expect(flow.authUrl).toBe(url);
      expect(open).toHaveBeenCalledTimes(studioOpens ? 1 : 0);
    } finally {
      manager.cancelAll();
      vi.restoreAllMocks();
    }
  });

  it("keeps Copilot's enterprise prompt separate from the device-code wait", () => {
    const write = vi.fn();
    let emitData: (data: Buffer) => void = () => {};
    vi.spyOn(pty, "spawnPtyProcess").mockReturnValue({
      backend: "node-pty", write, resize: vi.fn(), kill: vi.fn(),
      onData: cb => { emitData = cb; },
      onExit: vi.fn(), onError: vi.fn(),
    });
    const manager = new ProviderAuthManager({ piBin: "pi.exe", agentDirOverride: tmpdir() });
    try {
      const { flowId } = manager.startAccountLoginFlow("github-copilot");
      emitData(Buffer.from("GitHub Enterprise URL/domain (blank for github.com) (company.ghe.com): "));
      expect(manager.getFlow(flowId)).toMatchObject({ status: "waiting_input", promptMessage: expect.stringContaining("github.com") });
      manager.submitFlowInput(flowId, "");
      expect(write).toHaveBeenCalledWith("\r");
      expect(manager.getFlow(flowId)?.promptMessage).toBeUndefined();
      emitData(Buffer.from("\r\nOpen https://github.com/login/device and enter code: ABCD-1234\r\nWaiting for authentication...\r\n"));
      expect(manager.getFlow(flowId)).toMatchObject({
        status: "running", authUrl: "https://github.com/login/device", deviceCode: "ABCD-1234", promptMessage: undefined,
      });
    } finally {
      manager.cancelAll();
      vi.restoreAllMocks();
    }
  });
});

describe("selectAutoOpenUrl", () => {
  it("skips a docs link printed before the real authorization URL", () => {
    const lines = [
      "See https://docs.example.com/login for help",
      "Open https://auth.openai.com/authorize?a=1&b=2 in your browser"
    ];
    expect(selectAutoOpenUrl(lines)).toBe("https://auth.openai.com/authorize?a=1&b=2");
  });

  it("matches Chinese login instructions", () => {
    expect(selectAutoOpenUrl(["请打开 https://auth.openai.com/xyz 完成登录"])).toBe("https://auth.openai.com/xyz");
  });

  it("matches a URL on the line immediately following a login instruction", () => {
    const lines = [
      "See https://docs.example.com/guide for docs",
      "Open the following URL to sign in:",
      "https://auth.openai.com/authorize?code=123"
    ];
    expect(selectAutoOpenUrl(lines)).toBe("https://auth.openai.com/authorize?code=123");
  });

  it("returns null when no line reads like a login instruction", () => {
    expect(selectAutoOpenUrl(["https://example.com/xyz", "waiting..."])).toBeNull();
  });

  it("returns null for empty output", () => {
    expect(selectAutoOpenUrl([])).toBeNull();
  });
});
