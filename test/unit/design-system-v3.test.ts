import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { middleTruncatePath } from "../../web/src/components/ui/PathText.js";

const STYLES_DIR = path.resolve(import.meta.dirname, "../../web/src/styles");

describe("Design System v3 guardrails", () => {
  it("middleTruncatePath keeps head and filename intact without RTL mangling", () => {
    expect(middleTruncatePath("~/.pi/agent/AGENTS.md", 60)).toBe("~/.pi/agent/AGENTS.md");
    const longPosix = "~/.pi/agent/pi-studio/web-tools/0.48.0/node_modules/pi-web-access/dist/mcp-cli.js";
    const truncated = middleTruncatePath(longPosix, 46);
    expect(truncated.startsWith("~/.pi/")).toBe(true);
    expect(truncated.endsWith("mcp-cli.js")).toBe(true);
    expect(truncated).toContain("…");
    expect(truncated.length).toBeLessThanOrEqual(48);

    const longWin = "C:\\Users\\dev\\projects\\pi-web\\src\\server\\git-delivery.ts";
    const winTrunc = middleTruncatePath(longWin, 36);
    expect(winTrunc.startsWith("C:\\")).toBe(true);
    expect(winTrunc.endsWith("git-delivery.ts")).toBe(true);
    expect(winTrunc).toContain("…");
  });

  it("forbids CSS direction: rtl in stylesheets to prevent BiDi path mangling", () => {
    const cssFiles = fs.readdirSync(STYLES_DIR).filter((f) => f.endsWith(".css"));
    for (const file of cssFiles) {
      const content = fs.readFileSync(path.join(STYLES_DIR, file), "utf-8");
      // Strip comments before checking declarations
      const stripped = content.replace(/\/\*[\s\S]*?\*\//g, "");
      expect(stripped, `${file} must not use direction: rtl`).not.toMatch(/direction\s*:\s*rtl\b/i);
    }
  });

  it("defines 2 standard palettes + 10 special themes, Forge warn override, and zero external CDN URLs", () => {
    const tokens = fs.readFileSync(path.join(STYLES_DIR, "tokens.css"), "utf-8");
    expect(tokens).toContain(`[data-palette="blueprint"]`);
    expect(tokens).toContain(`[data-theme="dark"][data-palette="blueprint"]`);
    for (const special of ["prism", "forge", "aurora", "sakura", "astral", "eclipse", "abyss", "xuan", "fizz", "honey"]) {
      expect(tokens).toContain(`[data-palette="${special}"]`);
      expect(tokens).toContain(`[data-visual-mode="${special}"]`);
    }
    // Solar Forge gold accent shifts --warn toward copper-orange so warnings stay distinct from gold accent
    expect(tokens).toContain("--warn: #FB923C");
    // Density tiers synced with font-size presets
    expect(tokens).toContain(`[data-density="compact"]`);
    expect(tokens).toContain(`[data-density="comfortable"]`);

    const cssFiles = fs.readdirSync(STYLES_DIR).filter((f) => f.endsWith(".css"));
    for (const file of cssFiles) {
      const content = fs.readFileSync(path.join(STYLES_DIR, file), "utf-8");
      expect(content, `${file} must not load external CDN resources`).not.toMatch(/https?:\/\/fonts\.(googleapis|gstatic)\.com|unpkg\.com|cdn\.jsdelivr\.net/i);
    }
  });

  it("enforces native <dialog> scroll containment and discrete top-layer transitions in ui.css", () => {
    const uiCss = fs.readFileSync(path.join(STYLES_DIR, "ui.css"), "utf-8");
    expect(uiCss).toContain("dialog:modal");
    expect(uiCss).toContain("overscroll-behavior: contain");
    expect(uiCss).toContain("dialog::backdrop");
    expect(uiCss).toContain("transition-behavior: allow-discrete");
    expect(uiCss).toContain("@starting-style");
  });

  it("keeps the hidden settings radios positioned inside their own group", () => {
    const configCss = fs.readFileSync(path.join(STYLES_DIR, "config-v3.css"), "utf-8");
    expect(configCss).toMatch(/fieldset\.cfg-tristate\s*\{[^}]*\bposition:\s*relative\s*;/);
  });
});
