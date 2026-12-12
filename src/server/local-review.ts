import { existsSync } from "node:fs";
import type { Browser, BrowserContext } from "playwright";
import type { ReviewResult } from "../shared/local-review.js";

async function launch(signal: AbortSignal) {
  const { chromium } = await import("playwright");
  const channels = existsSync(chromium.executablePath()) ? ["chromium","chrome","msedge"] : ["chrome","msedge"];
  for (const channel of channels) {
    signal.throwIfAborted();
    try {
      return await chromium.launch({channel, headless:true, chromiumSandbox:true, timeout:8000,
        args:["--disable-background-networking","--disable-sync","--no-proxy-server","--disable-extensions"]});
    } catch { /* Try another installed channel. Never install a browser or attach to a profile. */ }
  }
  throw new Error("browser-unavailable");
}

async function inspect(context: BrowserContext, origin: string, result: ReviewResult) {
  const page = await context.newPage();
  let errors = 0;
  let blocked = 0;
  page.on("pageerror", () => errors++);
  context.on("page", popup => { if (popup !== page) void popup.close().catch(() => {}); });
  await context.routeWebSocket(/.*/, socket => { blocked++; void socket.close().catch(() => {}); });
  await context.route("**/*", async route => {
    const request = route.request();
    const deny = () => { blocked++; return route.abort().catch(() => {}); };
    const url = new URL(request.url());
    if (url.origin !== origin || url.username || url.password || !["GET","HEAD"].includes(request.method())) return deny();
    try {
      if (request.isNavigationRequest() && (request.frame() !== page.mainFrame() || url.href !== origin + "/")) return deny();
      // Don't let Chromium follow a permitted URL to an unchecked redirect target.
      const response = await route.fetch({maxRedirects:0,timeout:5000});
      if (response.status() >= 300 && response.status() < 400) return deny();
      if (response.status() >= 400 && url.pathname !== "/favicon.ico") errors++;
      const headers = response.headers();
      delete headers["set-cookie"];
      if (request.isNavigationRequest()) {
        const policy = "connect-src 'self'; frame-src 'none'; worker-src 'none'; form-action 'none'; object-src 'none'";
        headers["content-security-policy"] = [headers["content-security-policy"],policy].filter(Boolean).join(", ");
      }
      await route.fulfill({response,headers});
    } catch { await deny(); }
  });
  page.setDefaultTimeout(6000);
  const response = await page.goto(origin + "/",{waitUntil:"load"});
  if (!response?.ok() || !response.headers()["content-type"]?.includes("text/html")) throw new Error("not-html");
  await page.evaluate(async () => {
    await Promise.race([document.fonts.ready,new Promise(resolve => setTimeout(resolve,1000))]);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  const layout = await page.evaluate(() => {
    const overflow = Math.max(0,document.documentElement.scrollWidth - innerWidth);
    const empty = !document.body.innerText.trim() && !document.querySelector("img,svg,canvas,video,input,textarea");
    let covered = 0;
    for (const button of Array.from(document.querySelectorAll("button:not(:disabled),a[href],input:not(:disabled),textarea")).slice(0,200)) {
      const rect = button.getBoundingClientRect();
      const style = getComputedStyle(button);
      if (rect.width < 12 || rect.height < 12 || rect.top < 0 || rect.bottom > innerHeight ||
          rect.left < 0 || rect.right > innerWidth || style.visibility !== "visible" || style.pointerEvents === "none" ||
          style.opacity === "0" || button.closest("[inert],[aria-hidden=true]")) continue;
      const hit = document.elementFromPoint(rect.left + rect.width/2,rect.top + rect.height/2);
      if (hit && !button.contains(hit) && !hit.contains(button) && !hit.closest("label")?.contains(button)) covered++;
    }
    return {overflow,covered,empty};
  });
  const screenshot = await page.screenshot({type:"jpeg", quality:68, animations:"disabled", timeout:5000});
  if (new URL(page.url()).origin !== origin) throw new Error("unexpected-page");
  return {...result,...layout,errors,blocked,screenshot:screenshot.toString("base64")};
}

export async function runLocalReview(origin: string, widths: number[], signal: AbortSignal): Promise<ReviewResult[]> {
  let browser: Browser | undefined;
  const stop = () => { void browser?.close().catch(() => {}); };
  signal.addEventListener("abort",stop,{once:true});
  try {
    signal.throwIfAborted();
    browser = await launch(signal);
    const results: ReviewResult[] = [];
    for (const width of widths) for (const theme of ["light","dark"] as const) {
      signal.throwIfAborted();
      const height = width < 768 ? 844 : 900;
      const context = await browser.newContext({viewport:{width,height},colorScheme:theme, reducedMotion:"reduce",
        serviceWorkers:"block",acceptDownloads:false,permissions:[]});
      const base = {width,height,theme};
      try { results.push(await inspect(context,origin,base)); }
      catch { results.push({...base,failed:true}); }
      finally { await context.close().catch(() => {}); }
    }
    signal.throwIfAborted();
    return results;
  } finally {
    signal.removeEventListener("abort",stop);
    await browser?.close().catch(() => {});
  }
}
