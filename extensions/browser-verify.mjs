/**
 * Pi Studio built-in `browser_verify` autonomous isolated Playwright verification tool.
 * Runs strictly against explicit loopback origins (excluding Pi Studio's own port) inside a
 * fresh isolated Chromium context, returning structured console/pageerror/HTTP/layout verdicts
 * and persisting evidence screenshots for Delivery Artifact cards & `/goal` hard acceptance gates.
 */

export const BROWSER_VERIFY_TOOL_NAME = "browser_verify";
export const BROWSER_VERIFY_BRIDGE_TITLE = "__PI_STUDIO_BROWSER_VERIFY_V1__";

const STEP_SCHEMA = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: {
      type: "string",
      enum: ["goto", "click", "fill", "press", "waitForSelector", "assertText", "assertNoOverflow"]
    },
    path: { type: "string" },
    selector: { type: "string" },
    value: { type: "string" },
    key: { type: "string" },
    text: { type: "string" },
    timeoutMs: { type: "integer", minimum: 100, maximum: 15000 }
  },
  required: ["action"]
};

const BROWSER_VERIFY_PARAMETERS = {
  type: "object",
  additionalProperties: false,
  properties: {
    url: {
      type: "string",
      description:
        "Explicit loopback base URL with port (e.g. 'http://127.0.0.1:3000'). Non-loopback URLs and Pi Studio's own port are rejected."
    },
    label: {
      type: "string",
      description: "Optional human-readable check label (matches declared /plan browserChecks when applicable)."
    },
    routes: {
      type: "array",
      items: { type: "string" },
      maxItems: 6,
      description: "Optional list of same-origin relative routes to check (defaults to the path in `url`)."
    },
    themes: {
      type: "array",
      items: { type: "string", enum: ["light", "dark"] },
      description: "Optional color schemes to check (defaults to ['light'])."
    },
    viewports: {
      type: "array",
      maxItems: 4,
      items: {
        type: "object",
        additionalProperties: false,
        properties: {
          width: { type: "integer", minimum: 320, maximum: 2560 },
          height: { type: "integer", minimum: 400, maximum: 1800 }
        },
        required: ["width", "height"]
      },
      description: "Optional list of viewport dimensions (defaults to [{ width: 1280, height: 800 }])."
    },
    steps: {
      type: "array",
      maxItems: 20,
      items: STEP_SCHEMA,
      description: "Optional interactive Playwright steps executed on each route/viewport."
    },
    failOnOverflow: {
      type: "boolean",
      description: "Fail verification when horizontal overflow exceeds 2px (default true)."
    },
    failOnCovered: {
      type: "boolean",
      description: "Fail verification when visible interactive controls are covered by another element (default false)."
    },
    captureScreenshots: {
      type: "boolean",
      description: "Save evidence JPEG screenshots to session artifacts (default true)."
    }
  },
  required: ["url"]
};

const BROWSER_VERIFY_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    ok: { type: "boolean" },
    passed: { type: "boolean" },
    origin: { type: "string" },
    label: { type: "string" },
    consoleErrorCount: { type: "integer" },
    pageErrorCount: { type: "integer" },
    failedRequestCount: { type: "integer" },
    maxOverflowPx: { type: "integer" },
    maxCoveredControls: { type: "integer" },
    issues: { type: "array", items: { type: "string" } },
    results: { type: "array" },
    error: { type: "string" }
  },
  required: ["ok", "passed"]
};

export function formatBrowserVerifyText(summary) {
  const status = summary.passed ? "PASSED" : "FAILED";
  const header = [
    `[Browser Verify · ${status}${summary.label ? ` · ${summary.label}` : ""}] ${summary.origin}`,
    `Checks: ${summary.results.length} | consoleErrors=${summary.consoleErrorCount} | pageErrors=${summary.pageErrorCount} | failedRequests=${summary.failedRequestCount} | maxOverflow=${summary.maxOverflowPx}px | coveredControls=${summary.maxCoveredControls} | ${summary.durationMs}ms`
  ];
  if (Array.isArray(summary.issues) && summary.issues.length > 0) {
    header.push("Issues:", ...summary.issues.map((i) => `- ${i}`));
  }
  return header.join("\n");
}

async function callVerifyBridge(ctx, request, { signal, timeout = 55_000 } = {}) {
  if (process.env.PI_STUDIO_BROWSER_VERIFY !== "1" || typeof ctx?.ui?.input !== "function") {
    return null;
  }
  try {
    const raw = await ctx.ui.input(BROWSER_VERIFY_BRIDGE_TITLE, JSON.stringify(request), { signal, timeout });
    if (typeof raw !== "string" || !raw.trim()) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export default function browserVerifyExtension(pi) {
  pi.registerTool({
    name: BROWSER_VERIFY_TOOL_NAME,
    label: "Browser Verify",
    description:
      "Autonomously verify a local loopback web app in an isolated headless Chromium context. Checks multiple routes/themes/viewports, runs interactive steps, captures console/pageerror/4xx-5xx/horizontal overflow/covered controls, and saves evidence screenshots for Delivery Artifact and /goal verification.",
    promptSnippet: "Verify local loopback web UI routes, interactions, console/page errors, layout overflow, and screenshots",
    parameters: BROWSER_VERIFY_PARAMETERS,
    outputSchema: BROWSER_VERIFY_OUTPUT_SCHEMA,
    async execute(_toolCallId, params, signal, _onUpdate, ctx) {
      const res = await callVerifyBridge(ctx, params, { signal, timeout: 55_000 });
      if (!res) {
        const msg = "Autonomous browser verification bridge is unavailable in this session.";
        return {
          isError: true,
          structuredContent: { ok: false, passed: false, error: msg },
          content: [{ type: "text", text: msg }]
        };
      }
      if (!res.ok || !res.summary) {
        const msg = res.error || "Browser verification failed to run.";
        return {
          isError: true,
          structuredContent: { ok: false, passed: false, error: msg },
          content: [{ type: "text", text: msg }]
        };
      }
      const summary = res.summary;
      const structured = {
        ok: true,
        passed: Boolean(summary.passed),
        origin: summary.origin,
        ...(summary.label ? { label: summary.label } : {}),
        consoleErrorCount: summary.consoleErrorCount,
        pageErrorCount: summary.pageErrorCount,
        failedRequestCount: summary.failedRequestCount,
        maxOverflowPx: summary.maxOverflowPx,
        maxCoveredControls: summary.maxCoveredControls,
        issues: summary.issues,
        results: summary.results
      };
      return {
        // Keep isError=false when verification itself ran cleanly (so model & codemode can inspect structured issues);
        // details.browserVerify carries the authoritative passed/failed verdict for /goal and Delivery Artifact!
        details: { browserVerify: summary },
        structuredContent: structured,
        content: [{ type: "text", text: formatBrowserVerifyText(summary) }]
      };
    }
  });
}
