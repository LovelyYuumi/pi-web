// End-to-end Chromium verification for M9 (Workbench Task DAG Board) & M10 (Isolated Live Preview + DOM Element Picker + Source Locator).
// Run after `npm run build` with: node test/browser/live-preview-picker.mjs
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { startPiWebServer } from "../../dist/daemon.js";

const require = createRequire(import.meta.url);
const { chromium } = createRequire(require.resolve("@playwright/mcp/package.json"))("playwright");
const piBin = fileURLToPath(new URL("../fixtures/fake-pi.mjs", import.meta.url));

const root = await realpath(await mkdtemp(join(tmpdir(), "pi-studio-m9-m10-e2e-")));
const cwd = join(root, "demo-shop");
const agentDir = join(root, "agent");
await mkdir(join(cwd, "src", "components"), { recursive: true });
await mkdir(agentDir, { recursive: true });

await writeFile(
  join(cwd, "src", "components", "CheckoutCard.tsx"),
  [
    "export function CheckoutCard() {",
    "  return (",
    '    <div class="checkout-shell">',
    "      <h2>Order Summary</h2>",
    "      <button",
    '        id="pay-now-btn"',
    '        data-testid="checkout-pay-cta"',
    '        class="checkout-pay-cta"',
    "      >",
    "        Pay $49 Now",
    "      </button>",
    "    </div>",
    "  );",
    "}"
  ].join("\n"),
  "utf8"
);

const upstreamCookies = [];
const demoApp = http.createServer((req, res) => {
  upstreamCookies.push(req.headers.cookie || "");
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "SAMEORIGIN"
  });
  res.end(`<!doctype html>
<html>
  <head><meta charset="utf-8"><title>Demo Shop</title></head>
  <body style="margin:0;padding:24px;font-family:system-ui,sans-serif;">
    <div class="checkout-shell">
      <h2>Order Summary</h2>
      <button id="pay-now-btn" data-testid="checkout-pay-cta" class="checkout-pay-cta" style="display:inline-flex;align-items:center;gap:8px;padding:10px 20px;border-radius:8px;background:#2563eb;color:#fff;border:0;"><svg id="pay-icon-svg" width="16" height="16" viewBox="0 0 16 16"><path id="pay-icon-path" d="M2 2h12v12H2z" fill="currentColor"/></svg><span>Pay $49 Now</span></button>
      <button id="emit-err-btn" onclick="console.error('DEMO_PAYMENT_GATEWAY_503')">Trigger Console Error</button>
    </div>
  </body>
</html>`);
});

const appPort = await new Promise((resolvePort) => {
  demoApp.listen(0, "127.0.0.1", () => {
    const addr = demoApp.address();
    resolvePort(typeof addr === "object" && addr ? addr.port : 0);
  });
});

const service = await startPiWebServer({
  stateDir: join(root, "state"),
  preferredPort: 0,
  strictPort: true,
  offline: true,
  writeStateFiles: false,
  agentDirOverride: agentDir,
  sessionDirOverride: join(root, "sessions"),
  piBin
});

const studioErrors = [];
let browser;

try {
  const { projectId } = service.runtimes.registerProject(cwd, "Demo Shop");
  const handoff = service.auth.mintHandoff(projectId);
  browser = await chromium.launch({
    channel: existsSync(chromium.executablePath()) ? "chromium" : "chrome"
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 860 } });
  await context.addInitScript(() => {
    localStorage.setItem(
      "pi-studio:welcome-guide:v1",
      JSON.stringify({ completed: true, activeStep: 7, steps: {} })
    );
  });
  const page = await context.newPage();

  page.on("pageerror", (err) => {
    studioErrors.push(`pageerror: ${err.message}`);
  });
  page.on("response", (res) => {
    const u = res.url();
    if (u.startsWith(service.url) && res.status() >= 400) {
      studioErrors.push(`http ${res.status()}: ${u}`);
    }
  });

  await page.goto(`${service.url}/#code=${encodeURIComponent(handoff.handoffCode)}`);
  await page.locator(".composer-editor").waitFor({ timeout: 15_000 });

  // Ensure right workbench pane is open
  if (!(await page.locator("#workspace-workbench").isVisible())) {
    await page.locator('button[aria-controls="workspace-workbench"]').first().click();
    await page.locator("#workspace-workbench").waitFor();
  }

  // === Part 1: Verify M9 Workbench "任务" (Task DAG Board) ===
  await page.locator('#workspace-workbench .wb-pane-controls button[aria-label="任务"]').click();
  await page.locator(".tb-panel").waitFor();
  await page.locator(".tb-panel button", { hasText: "新建第一个任务板" }).click();
  await page.locator('.tb-form-card input[placeholder*="任务板标题"]').fill("Checkout Flow DAG");
  await page.locator('.tb-form-card input[placeholder*="首个节点"]').fill("Build CheckoutCard component");
  await page.locator(".tb-form-card button", { hasText: "创建任务板" }).click();

  await page.locator(".tb-node-card[data-node-id='T1']").waitFor();
  const diskTaskFiles = join(cwd, ".pi", "tasks", "checkout-flow-dag.json");
  assert.equal(existsSync(diskTaskFiles), true, "Created board must persist to .pi/tasks/checkout-flow-dag.json");
  const persistedDoc = JSON.parse(readFileSync(diskTaskFiles, "utf8"));
  assert.equal(persistedDoc.nodes[0].title, "Build CheckoutCard component");

  // === Part 2: Verify M10 Workbench "预览" (Isolated Live Preview + DOM Picker + Source Locator) ===
  await page.locator('#workspace-workbench .wb-pane-controls button[aria-label="预览"]').click();
  await page.locator(".lp-panel").waitFor();

  const urlInput = page.locator(".lp-url-input");
  await urlInput.fill(`http://127.0.0.1:${appPort}/`);
  await page.locator(".lp-url-form button[type='submit']").click();

  const iframeLoc = page.locator("iframe.lp-iframe");
  await iframeLoc.waitFor();
  const iframeSrc = await iframeLoc.getAttribute("src");
  assert.ok(iframeSrc && !iframeSrc.startsWith(service.url), "Preview iframe must run on an isolated port/origin");

  const previewFrame = page.frameLocator("iframe.lp-iframe");
  await previewFrame.locator("#pay-now-btn").waitFor({ timeout: 10_000 });

  // Verify upstream dev server NEVER received Pi Studio's `pi_web_sid` HttpOnly cookie
  assert.ok(upstreamCookies.length > 0, "Upstream dev app must have served requests");
  assert.equal(
    upstreamCookies.some((c) => c.includes("pi_web_sid")),
    false,
    "Upstream dev app must NEVER receive Pi Studio pi_web_sid cookie"
  );

  // Trigger a runtime console.error inside the previewed page and verify error counter updates to 1
  await previewFrame.locator("#emit-err-btn").click();
  await page.locator(".lp-err-btn.has-errors", { hasText: "1" }).waitFor({ timeout: 5_000 });

  // Activate DOM Element Picker and click directly on the nested `<svg id="pay-icon-svg">` inside `#pay-now-btn`
  await page.locator(".lp-picker-btn").click();
  await previewFrame.locator("#pay-icon-svg").hover();
  await previewFrame.locator("#pay-icon-svg").click();

  // Verify bottom Element Inspector Bar climbed from `<svg>` to `button#pay-now-btn` and located `src/components/CheckoutCard.tsx`
  await page.locator(".lp-inspector").waitFor({ timeout: 5_000 });
  await page.locator(".lp-el-selector", { hasText: "button#pay-now-btn" }).waitFor({ timeout: 5_000 });
  const sourceChip = page.locator(".lp-source-chip", { hasText: "src/components/CheckoutCard.tsx:" });
  await sourceChip.waitFor({ timeout: 5_000 });

  // Type an instruction and click "填入主输入框", verifying composer receives structured context + source line + runtime error
  await page.locator(".lp-note-input").fill("把按钮圆角改成 12px 并增加悬停态");
  await page.locator(".lp-inspector button", { hasText: "填入主输入框" }).click();

  await page.waitForFunction(() => {
    const el = document.querySelector(".composer-editor");
    const txt = el ? ("value" in el && typeof el.value === "string" ? el.value : el.textContent || "") : "";
    return txt.includes("CheckoutCard.tsx") && txt.includes("pay-now-btn");
  });

  const composerVal = await page.locator(".composer-editor").evaluate((el) =>
    "value" in el && typeof el.value === "string" ? el.value : el.textContent || ""
  );
  assert.ok(composerVal.includes("pay-now-btn"), "Composer draft must include picked selector");
  assert.ok(composerVal.includes("src/components/CheckoutCard.tsx:"), "Composer draft must include located file:line");
  assert.ok(composerVal.includes("DEMO_PAYMENT_GATEWAY_503"), "Composer draft must include captured page runtime error");
  assert.ok(composerVal.includes("把按钮圆角改成 12px 并增加悬停态"), "Composer draft must include user instruction");

  // Click the source chip to verify it opens CheckoutCard.tsx directly in Workbench editor
  await sourceChip.click();
  await page.locator(".wb-dyn-tab-btn", { hasText: "CheckoutCard" }).waitFor({ timeout: 5_000 });

  // Switch UI language to English and verify default-width sidebar footer renders both "Settings" and full SemVer unclipped
  await page.evaluate(() => {
    localStorage.setItem("pi-web-language", "en");
  });
  await page.reload();
  await page.locator(".sidebar-settings-btn span", { hasText: "Settings" }).waitFor({ timeout: 10_000 });
  const footerMetrics = await page.evaluate(() => {
    const settingsSpan = document.querySelector(".sidebar-settings-btn span");
    const verBtn = document.querySelector(".sidebar-version");
    return {
      settingsText: settingsSpan ? settingsSpan.textContent || "" : "",
      settingsClipped: settingsSpan ? settingsSpan.scrollWidth > settingsSpan.clientWidth + 1 : true,
      versionText: verBtn ? (verBtn.textContent || "").trim() : "",
      versionClipped: verBtn ? verBtn.scrollWidth > verBtn.clientWidth + 1 : true
    };
  });
  assert.equal(footerMetrics.settingsText, "Settings");
  assert.equal(footerMetrics.settingsClipped, false, "English sidebar Settings label must not ellipsize at default 228px width");
  assert.match(footerMetrics.versionText, /^v\d+\.\d+\.\d+/);
  assert.equal(footerMetrics.versionClipped, false, "Sidebar SemVer button must not truncate");

  assert.deepEqual(studioErrors, [], `Pi Studio main page must have zero HTTP 4xx/5xx or page errors: ${studioErrors.join("; ")}`);

  console.log(
    JSON.stringify({
      m9TaskBoardUiOk: true,
      m10CrossOriginIsolationOk: true,
      m10CookieStrippingOk: true,
      m10RuntimeErrorCaptureOk: true,
      m10ZeroPluginSourceLocatorOk: true,
      m10ComposerDraftInjectionOk: true
    })
  );
} finally {
  await browser?.close().catch(() => {});
  await service.stop().catch(() => {});
  await new Promise((r) => demoApp.close(() => r(undefined)));
  await rm(root, { recursive: true, force: true, maxRetries: 4, retryDelay: 80 });
}
