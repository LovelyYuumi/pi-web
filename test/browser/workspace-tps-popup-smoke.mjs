// Run after `npm run build`: node --test test/browser/workspace-tps-popup-smoke.mjs
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { startPiWebServer } from "../../dist/daemon.js";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const piBin = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));

// Use an interior point in the visible overlap, not the popup's shadow or a
// rounded corner. Do not infer paint order from bounding boxes alone.
const intersection = async (popup, bubble) => {
  const bubbleHandle = await bubble.elementHandle();
  try {
    const geometry = await popup.evaluate((panel, nextBubble) => {
      const panelRect = panel.getBoundingClientRect();
      const bubbleRect = nextBubble.getBoundingClientRect();
      const feedRect = nextBubble.closest(".feed-scroll").getBoundingClientRect();
      const left = Math.max(panelRect.left, bubbleRect.left, feedRect.left, 0);
      const right = Math.min(panelRect.right, bubbleRect.right, feedRect.right, innerWidth);
      const top = Math.max(panelRect.top, bubbleRect.top, feedRect.top, 0);
      const bottom = Math.min(panelRect.bottom, bubbleRect.bottom, feedRect.bottom, innerHeight);
      return { left, right, top, bottom, panelRect: panelRect.toJSON(), bubbleRect: bubbleRect.toJSON() };
    }, bubbleHandle);
    const { left, right, top, bottom } = geometry;
    assert.ok(right - left >= 16 && bottom - top >= 16,
      `Fixture must produce a real popup/next-prompt overlap: ${JSON.stringify(geometry)}`);
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  } finally {
    await bubbleHandle.dispose();
  }
};

async function assertHit(locator, point, message) {
  const hit = await locator.evaluate((expected, { x, y }) => {
    const actual = document.elementFromPoint(x, y);
    return {
      matches: expected.contains(actual),
      target: actual && `${actual.tagName}.${[...actual.classList].join(".")}`
    };
  }, point);
  assert.ok(hit.matches, `${message}; hit ${hit.target} at (${point.x}, ${point.y})`);
}

test("TPS popup stays open across the hover gap and receives pointer hits over the next turn", { timeout: 60_000 }, async (t) => {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "pi-web-tps-popup-")));
  let daemon;
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      try {
        await daemon?.stop();
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
      }
    }
  });

  const cwd = path.join(root, "workspace");
  await mkdir(cwd);
  daemon = await startPiWebServer({
    preferredPort: 0, strictPort: true, offline: true, writeStateFiles: false,
    agentDirOverride: path.join(root, "agent"), sessionDirOverride: path.join(root, "sessions"), piBin
  });
  const { url: origin, auth, runtimes } = daemon;
  const { projectId } = runtimes.registerProject(cwd);
  const { handoffCode } = auth.mintHandoff(projectId);

  const executablePath = process.env.PI_STUDIO_SMOKE_CHROME;
  const useBundled = process.env.CI || existsSync(chromium.executablePath());
  browser = await chromium.launch(executablePath ? { executablePath }
    : { channel: useBundled ? "chromium" : "chrome" });
  const context = await browser.newContext({
    locale: "zh-CN", serviceWorkers: "block", reducedMotion: "reduce",
    viewport: { width: 1120, height: 650 }
  });
  const timeout = 12_000;
  context.setDefaultTimeout(timeout);
  await context.addInitScript(() => {
    localStorage.setItem("pi-studio:welcome-guide:v1", JSON.stringify({ completed: true, activeStep: 7, steps: {} }));
  });
  await context.route(/^https?:\/\//, route => {
    return new URL(route.request().url()).origin === origin ? route.continue() : route.abort();
  });
  const page = await context.newPage();
  await page.goto(`${origin}/#code=${handoffCode}`);

  const composer = page.getByRole("textbox", { name: "消息内容", exact: true });
  const send = async text => {
    await composer.fill(text);
    await page.getByRole("button", { name: "发送消息", exact: true }).click();
  };
  const feed = page.locator(".feed-scroll");
  const turnFor = text => feed.locator("[data-turn-id]").filter({
    has: page.locator(".turn-user-bubble").filter({ hasText: text })
  });
  const first = turnFor("TPS stacking first turn");
  const next = turnFor("TPS stacking next turn");
  const trigger = first.getByRole("button", { name: "查看输出速度和模型参数", exact: true });
  const bubble = next.locator(".turn-user-bubble");
  await send(["TPS stacking first turn [TPS]", ...Array(5).fill("First prompt spacer")].join("\n"));
  await trigger.waitFor();
  // A wide bubble covers the panel horizontally; the long reply gives the
  // feed enough scroll range to open the first turn's popup downward.
  await send([
    "TPS stacking next turn [RICH_MD]",
    ...Array(6).fill("This intentionally wide next prompt creates a real overlap with the first turn's TPS popup.")
  ].join("\n"));
  await next.locator(".turn-tps-info-btn").waitFor();
  await page.evaluate(() => document.fonts.ready.then(() => {}));

  // Scroll as a reader would, above the long second reply. An upward wheel
  // also disengages the feed's short post-send auto-scroll pin.
  await feed.hover();
  const offset = await trigger.evaluate(button =>
    Math.round(button.getBoundingClientRect().top - button.closest(".feed-scroll").getBoundingClientRect().top - 36));
  assert.ok(offset < 0, `Expected to scroll upward from the settled second reply, got ${offset}`);
  await page.mouse.wheel(0, offset);
  const triggerHandle = await trigger.elementHandle();
  try {
    await page.waitForFunction(button => {
      const top = button.getBoundingClientRect().top - button.closest(".feed-scroll").getBoundingClientRect().top;
      return Math.abs(top - 36) < 4;
    }, triggerHandle, { timeout });
  } finally {
    await triggerHandle.dispose();
  }

  const popupId = await trigger.getAttribute("aria-controls");
  assert.ok(popupId, "TPS trigger must identify its details panel");
  const popup = page.locator(`[id=${JSON.stringify(popupId)}]`);
  for (const mode of ["hover", "click"]) {
    if (mode === "hover") {
      await trigger.hover();
    } else {
      await trigger.click();
      // Leave both trigger and popup past the hover-close grace period to verify pinning.
      await page.mouse.move(1, 1);
      await page.waitForTimeout(250);
      assert.equal(await trigger.getAttribute("aria-expanded"), "true", "Click must pin the popup after pointer exit");
    }
    await popup.getByText("输出速度（Decode TPS）", { exact: true }).waitFor();
    const point = await intersection(popup, bubble);
    await assertHit(popup, point, `${mode}: open popup must sit above the next prompt`);
    if (mode === "hover") {
      const { button, panel } = await popup.evaluate(element => ({
        button: element.closest(".turn-tps-wrap").querySelector(".turn-tps-info-btn").getBoundingClientRect().toJSON(),
        panel: element.getBoundingClientRect().toJSON()
      }));
      const x = button.left + button.width / 2;
      const y = panel.top + 12;
      assert.ok(panel.top > button.bottom && x > panel.left + 12 && x < panel.right - 12,
        "Fixture must have a clear downward path from the trigger across the gap");
      // Use intermediate events roughly 2px apart instead of jumping over the 8px gap.
      const steps = Math.ceil((y - (button.top + button.height / 2)) / 2);
      await page.mouse.move(x, y, { steps });
      await assertHit(popup, { x, y }, "Hover must survive crossing the gap into the panel");
    }
    await page.mouse.move(point.x, point.y);
    // The pending hover close must not fire while the pointer stays in the popup.
    if (mode === "hover") await page.waitForTimeout(250);
    assert.equal(await trigger.getAttribute("aria-expanded"), "true", `${mode}: moving into the panel must keep it open`);
    await page.keyboard.press("Escape");
    await popup.waitFor({ state: "hidden" });
    assert.equal(await trigger.getAttribute("aria-expanded"), "false", `${mode}: Escape must collapse the trigger`);
    await assertHit(bubble, point, `${mode}: closed popup must return pointer hits to the next prompt`);
  }

  await trigger.hover();
  await popup.waitFor();
  await page.mouse.move(1, 1);
  await popup.waitFor({ state: "hidden" });
  assert.equal(await trigger.getAttribute("aria-expanded"), "false", "Leaving a hover-only popup must close it");

  await trigger.click();
  await popup.waitFor();
  await composer.click();
  await popup.waitFor({ state: "hidden" });
  assert.equal(await trigger.getAttribute("aria-expanded"), "false", "An outside click must unpin and close the popup");
});
