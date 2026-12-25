import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket, WebSocketServer } from "ws";
import { locateDomElementSource } from "../../src/server/dom-source-locator.js";
import {
  LivePreviewProxyManager,
  sanitizeUpstreamSetCookies,
  stripFrameAncestorsFromCsp,
  stripStudioCookiesFromHeader
} from "../../src/server/live-preview-proxy.js";

const tempDirs: string[] = [];
const closers: Array<() => Promise<void>> = [];

function makeTempDir(prefix = "pi-studio-m10-"): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (closers.length > 0) {
    const close = closers.pop()!;
    await close().catch(() => {});
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("M10 LivePreviewProxyManager & DomSourceLocator", () => {
  it("enforces strict loopback-only target whitelist and blocks SSRF, credentials, daemonPort, and previewPort", async () => {
    const proxy = new LivePreviewProxyManager();
    closers.push(() => proxy.close());
    const previewPort = await proxy.start();

    await expect(
      proxy.createSession({
        projectId: "proj1",
        rawUrl: "https://example.com:443/",
        daemonPort: 4310,
        parentOrigin: "http://127.0.0.1:4310"
      })
    ).rejects.toThrow(/仅允许显式端口的本机回环服务/);

    await expect(
      proxy.createSession({
        projectId: "proj1",
        rawUrl: "http://169.254.169.254:80/latest/meta-data",
        daemonPort: 4310,
        parentOrigin: "http://127.0.0.1:4310"
      })
    ).rejects.toThrow(/仅允许显式端口的本机回环服务/);

    await expect(
      proxy.createSession({
        projectId: "proj1",
        rawUrl: "http://admin:secret@127.0.0.1:5173/",
        daemonPort: 4310,
        parentOrigin: "http://127.0.0.1:4310"
      })
    ).rejects.toThrow(/仅允许显式端口的本机回环服务/);

    await expect(
      proxy.createSession({
        projectId: "proj1",
        rawUrl: "http://127.0.0.1:4310/",
        daemonPort: 4310,
        parentOrigin: "http://127.0.0.1:4310"
      })
    ).rejects.toThrow(/禁止访问.*自身主端口/);

    await expect(
      proxy.createSession({
        projectId: "proj1",
        rawUrl: `http://127.0.0.1:${previewPort}/`,
        daemonPort: 4310,
        parentOrigin: "http://127.0.0.1:4310"
      })
    ).rejects.toThrow(/禁止将预览代理指向预览代理自身端口/);
  });

  it("strips pi_web_* cookies on HTTP & WS HMR upgrade, blocks cookie tossing, and injects bridge only into HTML", async () => {
    const observedUpstreamCookies: string[] = [];
    const observedWsCookies: string[] = [];
    const binaryPayload = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

    const appServer = http.createServer((req, res) => {
      observedUpstreamCookies.push(req.headers.cookie || "");
      if (req.url === "/logo.png") {
        res.writeHead(200, { "Content-Type": "image/png" });
        res.end(binaryPayload);
        return;
      }
      const html = `<!doctype html><html><body><button id="cta">Buy</button></body></html>`;
      const gz = gzipSync(Buffer.from(html, "utf8"));
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Encoding": "gzip",
        "X-Frame-Options": "DENY",
        "Content-Security-Policy": "default-src 'self'; frame-ancestors 'none'; script-src 'self'",
        "Set-Cookie": [
          "pi_web_sid=malicious_toss; Path=/",
          "dev_app_theme=dark; Path=/"
        ]
      });
      res.end(gz);
    });

    const wss = new WebSocketServer({ noServer: true });
    appServer.on("upgrade", (req, socket, head) => {
      observedWsCookies.push(req.headers.cookie || "");
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.on("message", (msg) => {
          ws.send(`echo:${msg.toString()}`);
        });
      });
    });

    const appPort = await new Promise<number>((resolvePort) => {
      appServer.listen(0, "127.0.0.1", () => {
        const addr = appServer.address();
        resolvePort(typeof addr === "object" && addr ? addr.port : 0);
      });
    });
    closers.push(
      () =>
        new Promise<void>((r) => {
          wss.close();
          appServer.close(() => r());
        })
    );

    const proxy = new LivePreviewProxyManager();
    closers.push(() => proxy.close());
    await proxy.start();

    const session = await proxy.createSession({
      projectId: "proj1",
      rawUrl: `http://127.0.0.1:${appPort}/dashboard?tab=billing`,
      daemonPort: 4399,
      parentOrigin: "http://127.0.0.1:4399"
    });
    expect(session.previewOrigin).not.toBe("http://127.0.0.1:4399");

    // 1. Bootstrap sets __pi_preview_sid and redirects to /dashboard?tab=billing
    const bootRes = await fetch(session.iframeUrl, { redirect: "manual" });
    expect(bootRes.status).toBe(302);
    expect(bootRes.headers.get("location")).toBe("/dashboard?tab=billing");
    const previewSidCookie = bootRes.headers.get("set-cookie")?.split(";")[0] ?? "";
    expect(previewSidCookie).toContain("__pi_preview_sid=");

    // 2. HTML response: decompresses gzip, injects bridge with nonce, strips X-Frame-Options & frame-ancestors, strips pi_web_sid
    const htmlRes = await fetch(`${session.previewOrigin}/dashboard?tab=billing`, {
      headers: {
        Cookie: `pi_web_sid=TOP_SECRET_STUDIO_COOKIE; ${previewSidCookie}; app_user=alice`
      }
    });
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get("x-frame-options")).toBeNull();
    expect(htmlRes.headers.get("content-security-policy")).toBe("default-src 'self'; script-src 'self'");
    const setCookieOut = htmlRes.headers.get("set-cookie") ?? "";
    expect(setCookieOut).toContain("dev_app_theme=dark");
    expect(setCookieOut).not.toContain("pi_web_sid");

    const htmlBody = await htmlRes.text();
    expect(htmlBody).toContain('data-pi-studio-preview="1"');
    expect(htmlBody).toContain(session.bridgeNonce);
    expect(observedUpstreamCookies[0]).toBe("app_user=alice");

    // 3. Binary response passes through byte-for-byte untouched
    const binRes = await fetch(`${session.previewOrigin}/logo.png`, {
      headers: { Cookie: previewSidCookie }
    });
    const binOut = Buffer.from(await binRes.arrayBuffer());
    expect(binOut.equals(binaryPayload)).toBe(true);

    // 4. WebSocket HMR upgrade forwards bidirectionally and strips pi_web_sid
    const wsUrl = session.previewOrigin.replace(/^http:/, "ws:") + "/@vite/hmr";
    const echoed = await new Promise<string>((resolveMsg, rejectMsg) => {
      const client = new WebSocket(wsUrl, {
        headers: {
          Cookie: `pi_web_sid=TOP_SECRET_STUDIO_COOKIE; ${previewSidCookie}; hmr_client=1`
        }
      });
      client.once("open", () => client.send("hmr-ping"));
      client.once("message", (data) => {
        const text = data.toString();
        client.close();
        resolveMsg(text);
      });
      client.once("error", rejectMsg);
    });
    expect(echoed).toBe("echo:hmr-ping");
    expect(observedWsCookies[0]).toBe("hmr_client=1");

    expect(stripStudioCookiesFromHeader("pi_web_sid=123; __pi_preview_sid=abc")).toBeUndefined();
    expect(sanitizeUpstreamSetCookies(["pi_web_sid=bad", "ok=1"])).toEqual(["ok=1"]);
    expect(stripFrameAncestorsFromCsp("frame-ancestors 'self'")).toBeUndefined();
  });

  it("locates exact file:line without plugins and blocks outside-root or secret sourceHints", async () => {
    const ws = makeTempDir("pi-studio-locator-ws-");
    const outside = makeTempDir("pi-studio-locator-out-");
    mkdirSync(join(ws, "src", "components"), { recursive: true });
    mkdirSync(join(ws, "src", "styles"), { recursive: true });

    writeFileSync(join(ws, ".env"), 'SECRET_TOKEN="do-not-leak"\n', "utf8");
    writeFileSync(join(outside, "Outside.tsx"), "export function Outside() { return null; }\n", "utf8");

    writeFileSync(
      join(ws, "src", "styles", "pricing.css"),
      `.pricing-upgrade-cta {\n  padding: 10px 18px;\n  border-radius: 8px;\n}\n`,
      "utf8"
    );
    writeFileSync(
      join(ws, "src", "components", "PricingCard.tsx"),
      [
        "export function PricingCard() {",
        "  return (",
        '    <section class="pricing-card">',
        "      <h3>Pro Plan</h3>",
        "      <button",
        '        id="upgrade-pro-btn"',
        '        data-testid="pricing-cta"',
        '        class="btn pricing-upgrade-cta"',
        "      >",
        "        立即升级专业版",
        "      </button>",
        "    </section>",
        "  );",
        "}"
      ].join("\n"),
      "utf8"
    );

    // Zero-plugin Tier-2 match ranks PricingCard.tsx above pricing.css and pinpoints the button line
    const res = await locateDomElementSource({
      workspaceRoot: ws,
      authorizedRoots: [ws],
      element: {
        tagName: "button",
        id: "upgrade-pro-btn",
        classList: ["btn", "pricing-upgrade-cta"],
        selector: "button#upgrade-pro-btn",
        testId: "pricing-cta",
        textPreview: "立即升级专业版",
        outerHtmlPreview: '<button id="upgrade-pro-btn" class="btn pricing-upgrade-cta">立即升级专业版</button>',
        rect: { x: 10, y: 20, width: 140, height: 36 },
        computedStyles: {
          display: "inline-flex",
          position: "static",
          fontSize: "14px",
          fontWeight: "600",
          color: "rgb(255,255,255)",
          backgroundColor: "rgb(37,99,235)",
          padding: "10px 18px",
          margin: "0px",
          borderRadius: "8px"
        },
        route: "/pricing"
      }
    });

    expect(res.candidates.length).toBeGreaterThanOrEqual(1);
    expect(res.candidates[0]!.relPath).toBe("src/components/PricingCard.tsx");
    expect(res.candidates[0]!.confidence).toBe("high");
    expect(res.candidates[0]!.line).toBeGreaterThanOrEqual(5);
    expect(res.candidates[0]!.line).toBeLessThanOrEqual(10);

    // Malicious sourceHint pointing outside workspace or to .env must be blocked
    const blockedRes = await locateDomElementSource({
      workspaceRoot: ws,
      authorizedRoots: [ws],
      element: {
        tagName: "div",
        classList: [],
        selector: "div",
        sourceHint: `${join(outside, "Outside.tsx")}:1`,
        textPreview: "",
        outerHtmlPreview: "<div></div>",
        rect: { x: 0, y: 0, width: 10, height: 10 },
        computedStyles: {
          display: "block",
          position: "static",
          fontSize: "12px",
          fontWeight: "400",
          color: "",
          backgroundColor: "",
          padding: "",
          margin: "",
          borderRadius: ""
        },
        route: "/"
      }
    });
    expect(blockedRes.candidates.some((c) => c.relPath.includes("Outside"))).toBe(false);

    const envRes = await locateDomElementSource({
      workspaceRoot: ws,
      authorizedRoots: [ws],
      element: {
        tagName: "div",
        classList: [],
        selector: "div",
        sourceHint: ".env:1",
        textPreview: "SECRET_TOKEN",
        outerHtmlPreview: "<div></div>",
        rect: { x: 0, y: 0, width: 10, height: 10 },
        computedStyles: {
          display: "block",
          position: "static",
          fontSize: "12px",
          fontWeight: "400",
          color: "",
          backgroundColor: "",
          padding: "",
          margin: "",
          borderRadius: ""
        },
        route: "/"
      }
    });
    expect(envRes.candidates.some((c) => c.relPath.includes(".env"))).toBe(false);
  });
});
