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
  const trigger = first.getByRole("button", { name: "查看本轮详情", exact: true });
  const bubble = next.locator(".turn-user-bubble");
  await send(["TPS stacking first turn [TPS]", ...Array(5).fill("First prompt spacer")].join("\n"));
  await trigger.waitFor();
  // The generic details button is also available for replies without timing.
  await first.locator(".turn-tps-pill").waitFor();
  assert.equal(await first.locator(".task-result").count(), 0, "Usage alone must not produce a checks row");
  assert.equal(await first.locator(".tps-tooltip").count(), 0, "The panel is mounted only while open");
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

  await page.mouse.move(1, 1);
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
      await page.waitForTimeout(400);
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
      // Cross the 8px gap with intermediate events so pointerleave fires inside the gap
      // without issuing 15+ sequential CDP round-trips that can exceed the grace timer on slow VMs.
      await page.mouse.move(x, button.bottom - 1);
      await page.mouse.move(x, y, { steps: 6 });
      await assertHit(popup, { x, y }, "Hover must survive crossing the gap into the panel");
    }
    await page.mouse.move(point.x, point.y);
    // The pending hover close must not fire while the pointer stays in the popup.
    if (mode === "hover") await page.waitForTimeout(400);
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

  const cache = first.locator(".task-cache-rate");
  await cache.click();
  const tabs = popup.getByRole("tab");
  assert.equal(await tabs.count(), 3);
  assert.equal(await tabs.nth(1).getAttribute("aria-selected"), "true");
  assert.match(await popup.getByRole("tabpanel").innerText(), /120.*30/);
  await tabs.nth(1).press("ArrowRight");
  await popup.locator(".tps-model-fields").first().waitFor();
  assert.equal(await tabs.nth(2).getAttribute("aria-selected"), "true");
  await tabs.nth(2).press("Home");
  await popup.locator(".turn-metric-help summary").click();
  assert.match(await popup.getByRole("tabpanel").innerText(), /生成速度用模型报告/);
  await page.keyboard.press("Escape");
  await popup.waitFor({state:"detached"});
  assert.equal(await cache.evaluate(button => document.activeElement === button), true);

  for (const [width,height] of [[1440,900],[768,576],[390,740],[320,510]]) {
    await page.setViewportSize({width,height});
    await trigger.evaluate(button => button.scrollIntoView({block:"center"}));
    await trigger.click();
    for (const i of [0,1,2]) {
      await tabs.nth(i).click();
      const geometry = await popup.evaluate(box => {
        const r = box.getBoundingClientRect();
        const feed = box.closest(".feed-scroll").getBoundingClientRect();
        const body = box.querySelector('[role="tabpanel"]');
        return { fits: r.left >= feed.left-1 && r.right <= feed.right+1 && r.top >= feed.top-1 && r.bottom <= feed.bottom+1,
          unobstructed: [0.3,0.5,0.7].every(x => box.contains(document.elementFromPoint(r.left + r.width*x,r.bottom - 16))),
          visible:body.clientHeight, overflow:Math.max(box.scrollWidth-box.clientWidth,body.scrollWidth-body.clientWidth) };
      });
      assert.ok(geometry.fits && geometry.unobstructed && geometry.visible >= 100 && geometry.overflow <= 1, width + "px " + JSON.stringify(geometry));
      if (process.env.PI_STUDIO_TEST_SHOTS) await popup.screenshot({
        path:path.join(process.env.PI_STUDIO_TEST_SHOTS, "turn-" + width + "-" + i + ".png")
      });
    }
    await popup.getByRole("button", {name:"关闭",exact:true}).click();
    await popup.waitFor({state:"detached"});
  }
});
