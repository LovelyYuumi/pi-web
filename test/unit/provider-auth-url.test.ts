import { describe, expect, it } from "vitest";
import { selectAutoOpenUrl } from "../../src/pi/provider-auth.js";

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