import crypto from "node:crypto";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import type { Browser, BrowserContext } from "playwright";
import type {
  BrowserVerifyFailedRequest,
  BrowserVerifyStep,
  BrowserVerifyStepResult,
  BrowserVerifySummary,
  BrowserVerifyViewportResult
} from "../shared/types.js";

const MAX_ROUTES = 6;
const MAX_VIEWPORTS = 4;
const MAX_STEPS = 20;
const DEFAULT_STEP_TIMEOUT_MS = 6_000;
const MAX_ERRORS_PER_BUCKET = 25;
const SAFE_SESSION_ID_RE = /^[a-zA-Z0-9._-]{1,120}$/;
const SAFE_ARTIFACT_NAME_RE = /^verify-[a-z0-9-]+\.(?:jpg|png)$/;

export interface BrowserVerifyRequest {
  url: string;
  label?: string;
  routes?: string[];
  themes?: Array<"light" | "dark">;
  viewports?: Array<{ width: number; height: number }>;
  steps?: BrowserVerifyStep[];
  failOnOverflow?: boolean;
  failOnCovered?: boolean;
  captureScreenshots?: boolean;
}

export interface BrowserVerifyRunOptions {
  daemonPort?: number;
  artifactsDir?: string;
  sessionId?: string;
  signal?: AbortSignal;
}

/**
 * Validates that a target URL points strictly to an explicit loopback host and port,
 * contains no embedded credentials, and does not target Pi Studio's own daemon port.
 */
export function parseLoopbackVerifyOrigin(
  rawUrl: string,
  daemonPort?: number
): { origin: string; initialRoute: string } | null {
  if (typeof rawUrl !== "string" || !rawUrl.trim()) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (parsed.username || parsed.password) return null;
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") return null;
  if (!parsed.port) return null;
  const portNum = Number(parsed.port);
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  if (daemonPort && portNum === daemonPort) return null;
  const initialRoute = `${parsed.pathname || "/"}${parsed.search || ""}`;
  return { origin: parsed.origin, initialRoute };
}

function normalizeRoute(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return "/";
  if (/^[a-z]+:/i.test(trimmed) || trimmed.startsWith("//")) return null;
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function sanitizeSessionBucket(sessionId: string | undefined): string {
  const clean = (sessionId || "default").replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 100);
  return SAFE_SESSION_ID_RE.test(clean) ? clean : "default";
}

async function launchIsolatedChromium(signal?: AbortSignal): Promise<Browser> {
  const { chromium } = await import("playwright");
  const channels = existsSync(chromium.executablePath()) ? ["chromium", "chrome", "msedge"] : ["chrome", "msedge"];
  let lastErr: unknown;
  for (const channel of channels) {
    signal?.throwIfAborted();
    try {
      return await chromium.launch({
        channel,
        headless: true,
        chromiumSandbox: true,
        timeout: 20_000,
        args: [
          "--disable-background-networking",
          "--disable-sync",
          "--no-proxy-server",
          "--disable-extensions"
        ]
      });
    } catch (err) {
      lastErr = err;
    }
  }
  throw new Error(
    `无法启动隔离 Chromium 浏览器进行验收：${lastErr instanceof Error ? lastErr.message : "browser-unavailable"}`
  );
}

async function measureLayout(page: import("playwright").Page) {
  return page.evaluate(() => {
    const overflowPx = Math.max(0, Math.round(document.documentElement.scrollWidth - window.innerWidth));
    const emptyPage =
      !document.body.innerText.trim() &&
      !document.querySelector("img,svg,canvas,video,input,textarea");
    let coveredControls = 0;
    const candidates = Array.from(
      document.querySelectorAll("button:not(:disabled),a[href],input:not(:disabled),textarea")
    ).slice(0, 200);
    for (const el of candidates) {
      const rect = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (
        rect.width < 12 ||
        rect.height < 12 ||
        rect.top < 0 ||
        rect.bottom > window.innerHeight ||
        rect.left < 0 ||
        rect.right > window.innerWidth ||
        style.visibility !== "visible" ||
        style.pointerEvents === "none" ||
        style.opacity === "0" ||
        el.closest("[inert],[aria-hidden=true]")
      ) {
        continue;
      }
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      if (hit && !el.contains(hit) && !hit.contains(el) && !hit.closest("label")?.contains(el)) {
        coveredControls++;
      }
    }
    return { overflowPx, coveredControls, emptyPage };
  });
}

async function runSingleContextCheck(opts: {
  context: BrowserContext;
  origin: string;
  route: string;
  width: number;
  height: number;
  theme: "light" | "dark";
  steps: readonly BrowserVerifyStep[];
  failOnOverflow: boolean;
  failOnCovered: boolean;
  screenshotTargetDir?: string;
  verifyId: string;
  shotIndex: number;
}): Promise<BrowserVerifyViewportResult> {
  const page = await opts.context.newPage();
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const failedRequests: BrowserVerifyFailedRequest[] = [];
  let blockedRequests = 0;

  page.on("console", (msg) => {
    if (msg.type() === "error" && consoleErrors.length < MAX_ERRORS_PER_BUCKET) {
      consoleErrors.push(msg.text().slice(0, 500));
    }
  });
  page.on("pageerror", (err) => {
    if (pageErrors.length < MAX_ERRORS_PER_BUCKET) {
      pageErrors.push((err instanceof Error ? err.message : String(err)).slice(0, 500));
    }
  });
  opts.context.on("page", (popup) => {
    if (popup !== page) void popup.close().catch(() => {});
  });
  await opts.context.routeWebSocket(/.*/, (socket) => {
    blockedRequests++;
    void socket.close().catch(() => {});
  });
  await opts.context.route("**/*", async (route) => {
    const request = route.request();
    const deny = () => {
      blockedRequests++;
      return route.abort().catch(() => {});
    };
    let url: URL;
    try {
      url = new URL(request.url());
    } catch {
      return deny();
    }
    if (url.origin !== opts.origin || url.username || url.password) {
      return deny();
    }
    const method = request.method().toUpperCase();
    if (!["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"].includes(method)) {
      return deny();
    }
    try {
      if (request.isNavigationRequest() && request.frame() !== page.mainFrame()) {
        return deny();
      }
      const response = await route.fetch({ maxRedirects: 0, timeout: 6_000 });
      if (response.status() >= 300 && response.status() < 400) {
        return deny();
      }
      if (response.status() >= 400 && url.pathname !== "/favicon.ico") {
        if (failedRequests.length < MAX_ERRORS_PER_BUCKET) {
          failedRequests.push({ method, url: `${url.pathname}${url.search}`, status: response.status() });
        }
      }
      const headers = { ...response.headers() };
      delete headers["set-cookie"];
      if (request.isNavigationRequest()) {
        const policy = "connect-src 'self'; frame-src 'none'; worker-src 'none'; object-src 'none'";
        headers["content-security-policy"] = [headers["content-security-policy"], policy]
          .filter(Boolean)
          .join(", ");
      }
      await route.fulfill({ response, headers });
    } catch {
      await deny();
    }
  });

  page.setDefaultTimeout(DEFAULT_STEP_TIMEOUT_MS);
  const stepResults: BrowserVerifyStepResult[] = [];
  let fatalError: string | undefined;

  try {
    const navRes = await page.goto(`${opts.origin}${opts.route}`, { waitUntil: "load", timeout: 10_000 });
    if (!navRes) {
      throw new Error(`页面未返回响应：${opts.route}`);
    }
    if (navRes.status() >= 400) {
      throw new Error(`页面返回 HTTP ${navRes.status()}：${opts.route}`);
    }
    await page.evaluate(async () => {
      await Promise.race([document.fonts.ready, new Promise((r) => setTimeout(r, 800))]);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });

    for (let idx = 0; idx < opts.steps.length; idx++) {
      const step = opts.steps[idx]!;
      try {
        if (step.action === "goto") {
          const nextRoute = normalizeRoute(step.path);
          if (!nextRoute) throw new Error(`不允许跨源路径：${step.path}`);
          const r = await page.goto(`${opts.origin}${nextRoute}`, { waitUntil: "load", timeout: 8_000 });
          if (!r || r.status() >= 400) throw new Error(`导航失败 HTTP ${r?.status() ?? "none"}`);
          stepResults.push({ index: idx + 1, action: "goto", passed: true, detail: nextRoute });
        } else if (step.action === "click") {
          await page.locator(step.selector).first().click({ timeout: DEFAULT_STEP_TIMEOUT_MS });
          stepResults.push({ index: idx + 1, action: "click", passed: true, detail: step.selector });
        } else if (step.action === "fill") {
          await page.locator(step.selector).first().fill(step.value, { timeout: DEFAULT_STEP_TIMEOUT_MS });
          stepResults.push({ index: idx + 1, action: "fill", passed: true, detail: step.selector });
        } else if (step.action === "press") {
          if (step.selector) {
            await page.locator(step.selector).first().press(step.key, { timeout: DEFAULT_STEP_TIMEOUT_MS });
          } else {
            await page.keyboard.press(step.key);
          }
          stepResults.push({ index: idx + 1, action: "press", passed: true, detail: step.key });
        } else if (step.action === "waitForSelector") {
          await page
            .locator(step.selector)
            .first()
            .waitFor({ state: "visible", timeout: Math.min(15_000, step.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS) });
          stepResults.push({ index: idx + 1, action: "waitForSelector", passed: true, detail: step.selector });
        } else if (step.action === "assertText") {
          const text = step.selector
            ? await page.locator(step.selector).first().innerText({ timeout: DEFAULT_STEP_TIMEOUT_MS })
            : await page.evaluate(() => document.body.innerText);
          if (!text.includes(step.text)) {
            throw new Error(`未找到预期文案 "${step.text}"`);
          }
          stepResults.push({ index: idx + 1, action: "assertText", passed: true, detail: step.text });
        } else if (step.action === "assertNoOverflow") {
          const measured = await measureLayout(page);
          if (measured.overflowPx > 2) {
            throw new Error(`检测到横向溢出 ${measured.overflowPx}px`);
          }
          stepResults.push({ index: idx + 1, action: "assertNoOverflow", passed: true, detail: "0px overflow" });
        }
      } catch (err) {
        stepResults.push({
          index: idx + 1,
          action: step.action,
          passed: false,
          error: err instanceof Error ? err.message : String(err)
        });
        break;
      }
    }

    await new Promise((r) => setTimeout(r, 80));
    const layout = await measureLayout(page);

    if (new URL(page.url()).origin !== opts.origin) {
      throw new Error("页面跳转超出了允许的本机回环源。");
    }

    let screenshotFile: string | undefined;
    if (opts.screenshotTargetDir) {
      mkdirSync(opts.screenshotTargetDir, { recursive: true, mode: 0o700 });
      const fileName = `verify-${opts.verifyId}-${opts.shotIndex}.jpg`;
      const shotBuf = await page.screenshot({
        type: "jpeg",
        quality: 74,
        animations: "disabled",
        timeout: 6_000
      });
      writeFileSync(join(opts.screenshotTargetDir, fileName), shotBuf, { mode: 0o600 });
      screenshotFile = fileName;
    }

    const allStepsOk = stepResults.every((s) => s.passed);
    const passed =
      allStepsOk &&
      consoleErrors.length === 0 &&
      pageErrors.length === 0 &&
      failedRequests.length === 0 &&
      !layout.emptyPage &&
      (!opts.failOnOverflow || layout.overflowPx <= 2) &&
      (!opts.failOnCovered || layout.coveredControls === 0);

    return {
      route: opts.route,
      width: opts.width,
      height: opts.height,
      theme: opts.theme,
      passed,
      consoleErrors,
      pageErrors,
      failedRequests,
      overflowPx: layout.overflowPx,
      coveredControls: layout.coveredControls,
      emptyPage: layout.emptyPage,
      blockedRequests,
      ...(stepResults.length > 0 ? { stepResults } : {}),
      ...(screenshotFile ? { screenshotFile } : {})
    };
  } catch (err) {
    fatalError = err instanceof Error ? err.message : String(err);
    return {
      route: opts.route,
      width: opts.width,
      height: opts.height,
      theme: opts.theme,
      passed: false,
      consoleErrors,
      pageErrors,
      failedRequests,
      overflowPx: 0,
      coveredControls: 0,
      emptyPage: true,
      blockedRequests,
      ...(stepResults.length > 0 ? { stepResults } : {}),
      error: fatalError
    };
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Executes an autonomous isolated Playwright verification sweep against a loopback origin.
 * Captures console errors, uncaught pageerrors, 4xx/5xx responses, horizontal overflow,
 * covered controls, step assertions, and optional evidence screenshots in private storage.
 */
export async function runBrowserVerification(
  req: BrowserVerifyRequest,
  opts: BrowserVerifyRunOptions = {}
): Promise<BrowserVerifySummary> {
  const startedAt = Date.now();
  const parsedOrigin = parseLoopbackVerifyOrigin(req.url, opts.daemonPort);
  if (!parsedOrigin) {
    throw new Error(
      "browser_verify 仅允许访问显式端口的本机回环地址（如 http://127.0.0.1:3000），且禁止访问 Pi Studio 自身端口或携带凭据。"
    );
  }

  const rawRoutes = Array.isArray(req.routes) && req.routes.length > 0 ? req.routes : [parsedOrigin.initialRoute];
  const routes: string[] = [];
  for (const r of rawRoutes.slice(0, MAX_ROUTES)) {
    const clean = normalizeRoute(r);
    if (!clean) throw new Error(`无效路由（仅允许同源相对路径）：${String(r)}`);
    if (!routes.includes(clean)) routes.push(clean);
  }

  const rawThemes = Array.isArray(req.themes) && req.themes.length > 0 ? req.themes : ["light"];
  const themes: Array<"light" | "dark"> = [];
  for (const t of rawThemes) {
    if ((t === "light" || t === "dark") && !themes.includes(t)) themes.push(t);
  }
  if (themes.length === 0) themes.push("light");

  const rawViewports =
    Array.isArray(req.viewports) && req.viewports.length > 0
      ? req.viewports
      : [{ width: 1280, height: 800 }];
  const viewports = rawViewports.slice(0, MAX_VIEWPORTS).map((vp) => ({
    width: Math.max(320, Math.min(2560, Math.floor(Number(vp.width) || 1280))),
    height: Math.max(400, Math.min(1800, Math.floor(Number(vp.height) || 800)))
  }));

  const steps = Array.isArray(req.steps) ? req.steps.slice(0, MAX_STEPS) : [];
  const failOnOverflow = req.failOnOverflow !== false;
  const failOnCovered = req.failOnCovered === true;
  const verifyId = crypto.randomBytes(5).toString("hex");
  const screenshotTargetDir =
    req.captureScreenshots !== false && opts.artifactsDir
      ? join(opts.artifactsDir, sanitizeSessionBucket(opts.sessionId))
      : undefined;

  let browser: Browser | undefined;
  const onAbort = () => {
    void browser?.close().catch(() => {});
  };
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  try {
    opts.signal?.throwIfAborted();
    browser = await launchIsolatedChromium(opts.signal);
    const results: BrowserVerifyViewportResult[] = [];
    let shotIndex = 0;

    for (const route of routes) {
      for (const vp of viewports) {
        for (const theme of themes) {
          opts.signal?.throwIfAborted();
          const context = await browser.newContext({
            viewport: { width: vp.width, height: vp.height },
            colorScheme: theme,
            reducedMotion: "reduce",
            serviceWorkers: "block",
            acceptDownloads: false,
            permissions: []
          });
          try {
            const res = await runSingleContextCheck({
              context,
              origin: parsedOrigin.origin,
              route,
              width: vp.width,
              height: vp.height,
              theme,
              steps,
              failOnOverflow,
              failOnCovered,
              screenshotTargetDir,
              verifyId,
              shotIndex: ++shotIndex
            });
            results.push(res);
          } finally {
            await context.close().catch(() => {});
          }
        }
      }
    }

    let consoleErrorCount = 0;
    let pageErrorCount = 0;
    let failedRequestCount = 0;
    let maxOverflowPx = 0;
    let maxCoveredControls = 0;
    const issues: string[] = [];

    for (const r of results) {
      consoleErrorCount += r.consoleErrors.length;
      pageErrorCount += r.pageErrors.length;
      failedRequestCount += r.failedRequests.length;
      if (r.overflowPx > maxOverflowPx) maxOverflowPx = r.overflowPx;
      if (r.coveredControls > maxCoveredControls) maxCoveredControls = r.coveredControls;

      const tag = `${r.route} (${r.width}×${r.height} ${r.theme})`;
      if (r.error) issues.push(`${tag}: ${r.error}`);
      if (r.emptyPage && !r.error) issues.push(`${tag}: 页面为空白`);
      for (const pe of r.pageErrors.slice(0, 3)) issues.push(`${tag} pageerror: ${pe}`);
      for (const ce of r.consoleErrors.slice(0, 3)) issues.push(`${tag} console.error: ${ce}`);
      for (const fr of r.failedRequests.slice(0, 3)) {
        issues.push(`${tag} HTTP ${fr.status}: ${fr.method} ${fr.url}`);
      }
      if (failOnOverflow && r.overflowPx > 2) {
        issues.push(`${tag}: 检测到横向溢出 ${r.overflowPx}px`);
      }
      if (failOnCovered && r.coveredControls > 0) {
        issues.push(`${tag}: 检测到 ${r.coveredControls} 个被遮挡控件`);
      }
      for (const st of r.stepResults ?? []) {
        if (!st.passed) {
          issues.push(`${tag} step #${st.index} (${st.action}): ${st.error || "failed"}`);
        }
      }
    }

    return {
      id: verifyId,
      origin: parsedOrigin.origin,
      ...(req.label?.trim() ? { label: req.label.trim().slice(0, 120) } : {}),
      passed: results.length > 0 && results.every((r) => r.passed),
      consoleErrorCount,
      pageErrorCount,
      failedRequestCount,
      maxOverflowPx,
      maxCoveredControls,
      issues: issues.slice(0, 20),
      results,
      createdAt: startedAt,
      durationMs: Math.max(1, Date.now() - startedAt)
    };
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
    await browser?.close().catch(() => {});
  }
}

/**
 * Safely reads a verification screenshot file from `<artifactsDir>/<sessionId>/<fileName>`.
 */
export function readVerifyArtifactFile(
  artifactsDir: string,
  sessionId: string,
  rawFileName: string
): { bytes: Buffer; mimeType: string } | null {
  const fileName = basename(rawFileName);
  if (!SAFE_ARTIFACT_NAME_RE.test(fileName)) return null;
  const bucket = sanitizeSessionBucket(sessionId);
  const fullPath = resolve(join(artifactsDir, bucket, fileName));
  const expectedDir = resolve(join(artifactsDir, bucket));
  if (!fullPath.startsWith(expectedDir + "/") && !fullPath.startsWith(expectedDir + "\\")) {
    return null;
  }
  if (!existsSync(fullPath)) return null;
  try {
    const stat = statSync(fullPath);
    if (!stat.isFile() || stat.size > 10 * 1024 * 1024) return null;
    const bytes = readFileSync(fullPath);
    return {
      bytes,
      mimeType: fileName.endsWith(".png") ? "image/png" : "image/jpeg"
    };
  } catch {
    return null;
  }
}
